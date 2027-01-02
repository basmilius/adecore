import { describe, expect, spyOn, test } from 'bun:test';
import { scheduledWakeupId, type ChatEvent, type ChatInfo } from '@adecore/agent-contracts';
import type { BackendEvent } from '../backends/backend.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { flush, info, rig } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';

test('a launched workflow stays open, warns on stalled progress and clears its warning on new progress', async () => {
    const clock = new ManualClock();
    const run = rig({ clock });
    const stopped: string[] = [];

    run.backend.stopTask = (taskId) => {
        stopped.push(taskId);
    };

    run.session.send('launch');
    await flush();
    run.event({ type: 'tool.started', ref: 'workflow', name: 'Workflow', input: {}, parentRef: null });
    run.event({ type: 'tool.done', ref: 'workflow', state: 'done', output: 'Workflow launched in background. Task ID: wf' });
    run.event({ type: 'workflow.progress', ref: 'workflow', workflow: { name: 'Build', taskId: 'wf', phases: [], agents: [] } });
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });

    const workflow = () => run.session.thread.list().find((item) => item.kind === 'tool' && item.name === 'Workflow');

    expect(workflow()).toMatchObject({ state: 'running' });
    clock.advance(5 * 60_000);
    expect(workflow()).toMatchObject({ state: 'running', workflow: { stalledAt: clock.now() } });
    expect(run.stops()).toBe(0);
    run.session.stopTask('wf');
    expect(stopped).toEqual(['wf']);
    expect(workflow()).toMatchObject({ state: 'running' });
    run.event({ type: 'workflow.progress', ref: 'workflow', workflow: { name: 'Build', phases: [], agents: [] } });
    expect(workflow()).toMatchObject({ workflow: { name: 'Build', stalledAt: undefined, lastProgressAt: clock.now() } });
    clock.advance(4 * 60_000);
    expect(workflow()).toMatchObject({ workflow: { stalledAt: undefined } });
    run.event({ type: 'task.done', ref: 'workflow', taskId: 'wf', ok: true, summary: 'finished' });
    clock.advance(60 * 60_000);
    expect(workflow()).toMatchObject({ state: 'done' });
    expect(() => run.session.stopTask('wf')).toThrow('no such task');
    expect(run.stops()).toBe(0);
    await run.session.dispose();
});

test('streamed output and progress keep a workflow alive without a walk through the thread', async () => {
    const clock = new ManualClock();
    const run = rig({ clock });
    run.session.send('launch');
    await flush();
    run.event({ type: 'tool.started', ref: 'workflow', name: 'Workflow', input: {}, parentRef: null });
    run.event({ type: 'tool.started', ref: 'build', name: 'Bash', input: { command: 'make' }, parentRef: null });
    const list = spyOn(run.session.thread, 'list');

    for (let i = 0; i < 100; i++) {
        run.event({ type: 'tool.output', ref: 'build', text: `line ${i}\n` });
        run.event({ type: 'tool.progress', ref: 'build', startedAt: null, description: null });
    }

    expect(list).not.toHaveBeenCalled();
    list.mockRestore();
    clock.advance(4 * 60_000);
    run.event({ type: 'tool.output', ref: 'workflow', text: 'phase two\n' });
    clock.advance(4 * 60_000);
    const workflow = run.session.thread.list().find((item) => item.kind === 'tool' && item.name === 'Workflow');
    expect(workflow).toMatchObject({ state: 'running', workflow: { lastProgressAt: clock.now() - 4 * 60_000, stalledAt: undefined } });
    clock.advance(60_000);
    expect(run.session.thread.get(workflow!.id)).toMatchObject({ workflow: { stalledAt: clock.now() } });
    await run.session.dispose();
});

describe('the steps of a running workflow', () => {
    const step = (ref: string, description: string): BackendEvent => ({ type: 'tool.progress', ref, startedAt: null, description });

    const launch = async () => {
        const clock = new ManualClock();
        const sent: { at: number; event: ChatEvent }[] = [];
        const run = rig({ clock, emit: (event) => sent.push({ at: clock.now(), event }) });

        run.session.send('launch');
        await flush();
        run.event({ type: 'tool.started', ref: 'workflow', name: 'Workflow', input: {}, parentRef: null });
        run.event({ type: 'tool.done', ref: 'workflow', state: 'done', output: 'Workflow launched in background. Task ID: wf' });
        run.event({ type: 'workflow.progress', ref: 'workflow', workflow: { name: 'Build', taskId: 'wf', phases: [], agents: [] } });
        sent.length = 0;

        const workflow = () => {
            const item = run.session.thread.list().find((entry) => entry.kind === 'tool' && entry.name === 'Workflow');

            return item?.kind === 'tool' ? item : undefined;
        };

        return { run, clock, sent, workflow };
    };

    test('a step sends nothing, and a report of the agents goes out once', async () => {
        const { run, clock, sent, workflow } = await launch();

        clock.advance(300);
        run.event(step('workflow', 'Read: one'));
        expect(sent).toEqual([]);
        expect(workflow()).toMatchObject({ progress: { description: 'Read: one' }, workflow: { name: 'Build', lastProgressAt: clock.now() } });

        run.event({ type: 'workflow.progress', ref: 'workflow', workflow: { name: 'Build', phases: [{ index: 1, title: 'Test' }], agents: [] } });
        expect(sent.map(({ event }) => event)).toMatchObject([{ type: 'item', item: { workflow: { phases: [{ title: 'Test' }] } } }]);
        await run.session.dispose();
    });

    test('steps alone keep it from stalling, with an event at least every minute', async () => {
        const { run, clock, sent, workflow } = await launch();
        let last = clock.now();

        for (let i = 0; i < 60; i++) {
            clock.advance(10_000);
            run.event(step('workflow', `Read: ${i}`));
            last = sent.at(-1)?.at ?? last;
            expect(clock.now() - last).toBeLessThan(60_000);
        }

        expect(sent).toHaveLength(10);
        expect(workflow()?.workflow?.stalledAt).toBeUndefined();
        await run.session.dispose();
    });

    test('five minutes without a step warn, and the next step takes the warning back in one event', async () => {
        const { run, clock, sent, workflow } = await launch();

        clock.advance(4 * 60_000);
        run.event(step('workflow', 'Read: one'));
        clock.advance(5 * 60_000 - 1);
        expect(workflow()?.workflow?.stalledAt).toBeUndefined();
        clock.advance(1);
        expect(workflow()?.workflow?.stalledAt).toBe(clock.now());

        sent.length = 0;
        clock.advance(1_000);
        run.event(step('workflow', 'Read: two'));
        expect(sent).toHaveLength(1);
        expect(sent[0]?.event).toMatchObject({ item: { progress: { description: 'Read: two' }, workflow: { stalledAt: undefined } } });
        await run.session.dispose();
    });

    test('a step of any other call still goes out every time', async () => {
        const { run, sent } = await launch();

        run.event({ type: 'tool.started', ref: 'build', name: 'Bash', input: { command: 'make' }, parentRef: null });
        sent.length = 0;
        run.event(step('build', 'Compile'));
        run.event(step('build', 'Link'));
        expect(sent.map(({ event }) => event)).toMatchObject([
            { item: { name: 'Bash', progress: { description: 'Compile' } } },
            { item: { name: 'Bash', progress: { description: 'Link' } } }
        ]);
        await run.session.dispose();
    });
});

describe('background work recovered from a stored chat', () => {
    const main: import('@adecore/agent-contracts').ChatTurnItem = {
        id: 'main',
        turnId: 'main',
        kind: 'turn',
        createdAt: 1,
        endedAt: 2,
        state: 'done',
        costUsd: 0
    };

    const row: import('@adecore/agent-contracts').ChatSubagentItem = {
        id: 'worker',
        kind: 'subagent',
        turnId: 'main',
        createdAt: 1,
        toolUseId: 'native-worker',
        description: 'Native worker',
        subagentType: null,
        prompt: null,
        status: 'running',
        background: true,
        summary: null,
        result: null,
        startedAt: 1,
        finishedAt: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false
    };

    test('a lost workflow and native agent keep one durable notice for the next provider prompt', async () => {
        const first = rig({
            items: [
                main,
                row,
                {
                    id: 'wf',
                    turnId: 'main',
                    kind: 'tool',
                    createdAt: 1,
                    toolUseId: 'workflow',
                    name: 'Workflow',
                    input: {},
                    output: 'launched',
                    state: 'running',
                    parentToolUseId: null
                }
            ]
        });

        first.session.settleStored(first.session.info.selection, { resumeTurnId: null, reason: null });
        await first.session.settleOrphanedSubagents();
        expect(first.session.thread.get('worker')).toMatchObject({ status: 'failed' });
        expect(first.session.thread.get('wf')).toMatchObject({ state: 'error', stopped: true });
        expect(first.session.preambles).toHaveLength(1);

        const second = rig({
            info: structuredClone(first.session.info),
            items: structuredClone(first.session.thread.list()),
            preambles: [...first.session.preambles]
        });

        second.session.settleStored(second.session.info.selection, { resumeTurnId: null, reason: null });
        await second.session.settleOrphanedSubagents();
        expect(second.session.preambles).toHaveLength(1);
        second.session.send('continue');
        await flush();
        expect(second.sent[0]?.preamble).toContain('will not send a result');
        expect(second.sent[0]?.preamble).toContain('Native worker');
        expect(second.sent[0]?.preamble).toContain('- workflow "workflow"');
        expect(second.session.preambles).toHaveLength(0);
        await first.session.dispose();
        await second.session.dispose();
    });

    test('one note names the interrupted turn and every lost command, subagent and workflow', async () => {
        const running: import('@adecore/agent-contracts').ChatTurnItem = { ...main, state: 'running', endedAt: null };

        const run = rig({
            info: {
                ...info(),
                status: 'running',
                activeTurnId: 'main',
                background: [
                    { id: 'b1', kind: 'shell', description: 'Watch CI', command: 'gh run watch 42 --exit-status', startedAt: 1 },
                    { id: 'b2', kind: 'monitor', description: 'Tail the log', command: null, startedAt: 1 }
                ]
            },
            items: [
                running,
                { id: 'u', kind: 'user', createdAt: 1, turnId: 'main', text: 'ship the release' },
                row,
                {
                    id: 'wf',
                    turnId: 'main',
                    kind: 'tool',
                    createdAt: 1,
                    toolUseId: 'workflow',
                    name: 'Workflow',
                    input: {},
                    output: 'launched',
                    state: 'running',
                    parentToolUseId: null,
                    workflow: { name: 'Build', phases: [], agents: [] }
                }
            ]
        });

        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: 'it was not resumed' });
        const lost = await run.session.settleOrphanedSubagents();

        expect(lost).toMatchObject({ noteId: 'lost:b1 b2 wf worker', turnId: 'main', resumed: false });
        expect(run.session.preambles).toEqual([
            [
                'The machine restarted during your turn on "ship the release", which ended there.',
                'This background work ended with it and will not send a result:',
                '- command "gh run watch 42 --exit-status"',
                '- monitor "Tail the log"',
                '- workflow "Build"',
                '- subagent "Native worker"',
                'Restart what is still needed.'
            ].join('\n')
        ]);
        expect(run.session.info.background).toEqual([]);
        await run.session.dispose();
    });

    test('a resumed turn hears the note with its resume prompt, and the host owes no wake', async () => {
        const running: import('@adecore/agent-contracts').ChatTurnItem = { ...main, state: 'running', endedAt: null };

        const run = rig({
            info: {
                ...info(),
                status: 'running',
                activeTurnId: 'main',
                background: [{ id: 'b1', kind: 'shell', description: '', command: 'bun dev', startedAt: 1 }]
            },
            items: [running, { id: 'u', kind: 'user', createdAt: 1, turnId: 'main', text: 'start the server' }]
        });

        run.session.settleStored(run.session.info.selection, { resumeTurnId: 'main', reason: null });
        const lost = await run.session.settleOrphanedSubagents();

        expect(lost).toMatchObject({ turnId: 'main', resumed: true });
        await run.session.resume('main', 2, { prompt: 'Go on.', note: 'Resumed.', preamble: null });
        await flush();
        expect(run.sent[0]?.preamble).toContain('during your turn on "start the server", which is taken up again now');
        expect(run.sent[0]?.preamble).toContain('- command "bun dev"');
        await run.session.dispose();
    });

    test('the wake after a restart lapses once a turn opened or a person stopped the chat', async () => {
        const background = [{ id: 'b1', kind: 'shell' as const, description: '', command: 'gh run watch', startedAt: 1 }];
        const first = rig({ info: { ...info(), background }, items: [main] });
        first.session.settleStored(first.session.info.selection, { resumeTurnId: null, reason: null });
        const lost = await first.session.settleOrphanedSubagents();

        expect(lost).toMatchObject({ noteId: 'lost:b1', turnId: null, resumed: false });
        expect(first.session.thread.get('lost:b1')).toMatchObject({ text: expect.stringMatching(/^The machine restarted\.\n/) });
        expect(first.session.owesRestartWake('lost:b1')).toBe(true);
        expect(first.session.owesRestartWake('lost:other')).toBe(false);
        first.session.send('what now?');
        await flush();
        expect(first.session.owesRestartWake('lost:b1')).toBe(false);

        const second = rig({ info: { ...info(), background }, items: [main] });
        second.session.settleStored(second.session.info.selection, { resumeTurnId: null, reason: null });
        await second.session.settleOrphanedSubagents();
        second.session.cancel();
        expect(second.session.owesRestartWake('lost:b1')).toBe(false);
        await first.session.dispose();
        await second.session.dispose();
    });

    test('the commands stay stored until the note about them is written, and a host ending the CLI keeps the wake', async () => {
        const background = [{ id: 'b1', kind: 'shell' as const, description: '', command: 'gh run watch', startedAt: 1 }];
        const run = rig({ info: { ...info(), background }, items: [main] });
        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: null });

        expect(run.session.info.background).toEqual(background);

        await run.session.settleOrphanedSubagents();
        run.session.end('the opener stopped');

        expect(run.session.info.background).toEqual([]);
        expect(run.session.owesRestartWake('lost:b1')).toBe(true);
        await run.session.dispose();
    });

    test('a workflow the restart took stays running on disk until the note about it is written', async () => {
        const workflow = {
            id: 'wf',
            turnId: 'main',
            kind: 'tool' as const,
            createdAt: 1,
            toolUseId: 'workflow',
            name: 'Workflow',
            input: {},
            output: 'launched',
            state: 'running' as const,
            parentToolUseId: null,
            workflow: { name: 'Build', phases: [], agents: [] }
        };

        const run = rig({ items: [main, workflow] });
        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: null });

        expect(run.session.thread.get('wf')).toMatchObject({ state: 'running' });

        const lost = await run.session.settleOrphanedSubagents();

        expect(lost).toMatchObject({ noteId: 'lost:wf' });
        expect(run.session.thread.get('wf')).not.toMatchObject({ state: 'running' });
        await run.session.dispose();
    });

    test('a lost subagent is marked failed only after the note about it is written', async () => {
        const run = rig({ items: [main, row] });
        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: null });
        const upsert = spyOn(run.session.thread, 'upsert');
        await run.session.settleOrphanedSubagents();

        const written = upsert.mock.calls.map(([item]) => `${item.id}:${'status' in item ? item.status : item.kind}`);

        expect(written.indexOf('lost:worker:note')).toBeGreaterThanOrEqual(0);
        expect(written.indexOf('lost:worker:note')).toBeLessThan(written.indexOf('worker:failed'));
        upsert.mockRestore();
        await run.session.dispose();
    });

    test('a subagent a note already told about is marked failed without a second note', async () => {
        const told = { id: 'lost:worker', kind: 'note' as const, createdAt: 1, turnId: null, level: 'warning' as const, text: 'the worker was lost' };
        const run = rig({ items: [main, row, told] });
        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: null });
        const lost = await run.session.settleOrphanedSubagents();

        expect(lost).toBeNull();
        expect(run.session.thread.get('worker')).toMatchObject({ status: 'failed' });
        await run.session.dispose();
    });

    test('a command an older note per command already told is not told again', async () => {
        const background = [{ id: 'b1', kind: 'shell' as const, description: '', command: 'gh run watch', startedAt: 1 }];
        const told = { id: 'lost-command-b1', kind: 'note' as const, createdAt: 1, turnId: null, level: 'warning' as const, text: 'gh run watch was lost' };
        const run = rig({ info: { ...info(), background }, items: [main, told] });
        run.session.settleStored(run.session.info.selection, { resumeTurnId: null, reason: null });
        const lost = await run.session.settleOrphanedSubagents();

        expect(lost).toBeNull();
        expect(run.session.thread.get('lost:b1')).toBeUndefined();
        expect(run.session.info.background).toEqual([]);
        await run.session.dispose();
    });

    test('a completed native transcript is recovered before deciding the work was lost', async () => {
        const recovered = rig({ items: [main, row], subagentSettlement: async () => ({ report: 'finished work', finishedAt: 3 }) });
        recovered.session.settleStored(recovered.session.info.selection, { resumeTurnId: null, reason: null });
        await recovered.session.settleOrphanedSubagents();
        expect(recovered.session.thread.get('worker')).toMatchObject({ status: 'done', result: 'finished work' });
        expect(recovered.session.preambles).toEqual([]);
        await recovered.session.dispose();
    });

    test('a turn the machine could not resume ends with the last thing it did, not at its start', async () => {
        const running: import('@adecore/agent-contracts').ChatTurnItem = { ...main, state: 'running', endedAt: null, createdAt: 1_000 };

        const stopped = rig({
            info: { ...info(), status: 'running', activeTurnId: 'main' },
            items: [
                running,
                { id: 'u', kind: 'user', createdAt: 1_000, turnId: 'main', text: 'count to thirty' },
                { id: 'a', kind: 'assistant', createdAt: 9_000, turnId: 'main', text: 'One, two, three.', streaming: true }
            ]
        });

        stopped.session.settleStored(stopped.session.info.selection, { resumeTurnId: null, reason: 'it was already resumed after an earlier restart' });
        expect(stopped.session.thread.get('main')).toMatchObject({ state: 'aborted', endedAt: 9_000 });
        await stopped.session.dispose();
    });

    test('a chat of another provider id that runs Claude Code recovers from its transcript too', async () => {
        const recovered = rig({
            info: { ...info(), provider: 'anthropic-claude-api' },
            items: [main, row],
            subagentSettlement: async () => ({ report: 'finished work', finishedAt: 3 })
        });

        recovered.session.settleStored(recovered.session.info.selection, { resumeTurnId: null, reason: null });
        await recovered.session.settleOrphanedSubagents();
        expect(recovered.session.thread.get('worker')).toMatchObject({ status: 'done', result: 'finished work' });
        await recovered.session.dispose();
    });
});

describe('subagents still at work after the turn', () => {
    test('say so on the info until the last one settles, once per change', async () => {
        const infos: ChatInfo[] = [];
        const run = rig({ emit: (event) => (event.type === 'info' ? infos.push(event.info) : undefined) });
        run.session.send('go');
        await flush();

        run.event({
            type: 'tool.started',
            ref: 'toolu_agent',
            name: 'Agent',
            input: { description: 'Scan', subagent_type: 'Explore', prompt: 'look around', run_in_background: true },
            parentRef: null
        });

        run.event({ type: 'task.started', ref: 'toolu_agent', description: 'Scan', subagentType: 'Explore', prompt: null, background: true });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(run.session.info).toMatchObject({ status: 'idle', delegating: true });
        const said = infos.length;
        run.event({ type: 'task.progress', ref: 'toolu_agent', summary: 'Running Grep', lastTool: 'Grep', usage: null });
        expect(infos).toHaveLength(said);
        run.event({ type: 'task.done', ref: 'toolu_agent', summary: 'Found it', ok: true });
        expect(run.session.info.delegating).toBeUndefined();
        await run.session.dispose();
    });

    test('are named on the info, foreground ones too, until the next message after they settled', async () => {
        const run = rig();
        run.session.send('go');
        await flush();

        for (const [ref, description] of [
            ['first', 'Build the calendar'],
            ['second', 'Build the weather']
        ] as const) {
            run.event({ type: 'task.started', ref, description, subagentType: 'general-purpose', prompt: null, background: false });
        }

        run.event({ type: 'task.done', ref: 'first', summary: 'Built', ok: true });
        expect(run.session.info.subagents).toMatchObject([
            { toolUseId: 'first', title: 'Build the calendar', status: 'done' },
            { toolUseId: 'second', title: 'Build the weather', status: 'running' }
        ]);

        run.event({ type: 'task.done', ref: 'second', summary: 'Built', ok: true });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(run.session.info.subagents).toHaveLength(2);

        run.session.send('thanks');
        await flush();
        expect(run.session.info.subagents).toBeUndefined();
        await run.session.dispose();
    });
});

describe('stopping one subagent of the CLI', () => {
    const started = (ref: string, taskId: string | null): BackendEvent => ({
        type: 'task.started',
        ref,
        taskId,
        description: ref,
        subagentType: 'general-purpose',
        prompt: null,
        background: false
    });

    const row = (session: ChatSession, toolUseId: string) => session.thread.find('subagent', (item) => item.toolUseId === toolUseId);

    test('the process that started it gets one stop_task, and the row settles as failed with a note', async () => {
        const run = rig();
        const stopped: string[] = [];

        run.backend.stopTask = (taskId) => {
            stopped.push(taskId);
        };

        run.session.send('go');
        await flush();
        run.event(started('t1', 'a-one'));
        run.event(started('t2', 'a-two'));
        expect(run.session.stopSubagent('t1')).toBe('stopping');
        expect(stopped).toEqual(['a-one']);
        run.event({ type: 'task.done', ref: 't1', taskId: 'a-one', summary: 'Stopped', ok: false });
        expect(row(run.session, 't1')).toMatchObject({ status: 'failed', stopped: true });
        expect(row(run.session, 't2')).toMatchObject({ status: 'running' });
        expect(run.session.thread.get('stopped-t1')).toMatchObject({ kind: 'note', text: '"t1" was stopped.' });
        expect(stopped).toEqual(['a-one']);
        await run.session.dispose();
    });

    test('a sub-agent that finished by itself before the stop arrived gets no stopped note', async () => {
        const run = rig();
        run.backend.stopTask = () => undefined;
        run.session.send('go');
        await flush();
        run.event(started('t1', 'a-one'));
        run.session.stopSubagent('t1');
        run.event({ type: 'task.done', ref: 't1', taskId: 'a-one', summary: 'Done', ok: true });
        expect(run.session.thread.get('stopped-t1')).toBeUndefined();
        await run.session.dispose();
    });

    test('a stop the CLI refuses leaves a note while a turn runs and marks the row once none does', async () => {
        const run = rig();
        run.backend.stopTask = () => undefined;
        run.session.send('go');
        await flush();
        run.event(started('t1', 'a-one'));
        run.session.stopSubagent('t1');
        run.event({ type: 'stop.refused', taskId: 'a-one', message: 'no such task' });
        expect(row(run.session, 't1')).toMatchObject({ status: 'running' });
        expect(run.session.thread.list().some((item) => item.kind === 'note' && item.text.includes('could not be stopped: no such task'))).toBe(true);
        // The entry is gone, so a later settle writes no stopped note.
        run.event({ type: 'task.done', ref: 't1', taskId: 'a-one', summary: null, ok: false });
        expect(run.session.thread.get('stopped-t1')).toBeUndefined();

        run.event(started('t2', 'a-two'));
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.stopSubagent('t2');
        run.event({ type: 'stop.refused', taskId: 'a-two', message: 'no such task' });
        expect(row(run.session, 't2')).toMatchObject({ status: 'failed' });
        await run.session.dispose();
    });

    test('a process that did not start it refuses while a turn runs and marks it otherwise', async () => {
        const run = rig();
        const stopped: string[] = [];

        run.backend.stopTask = (taskId) => {
            stopped.push(taskId);
        };

        run.session.send('go');
        await flush();
        run.event(started('t1', 'a-one'));
        run.event({ type: 'exit', exitCode: 1 });
        run.session.send('again');
        await flush();
        expect(run.session.thread.info.activeTurnId).not.toBeNull();
        expect(() => run.session.stopSubagent('t1')).toThrow('belongs to a process that has ended');
        expect(stopped).toEqual([]);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(run.session.stopSubagent('t1')).toBe('marked');
        expect(stopped).toEqual([]);
        await run.session.dispose();
    });

    test('only the process that announced an agent has it, also once a message woke it under another call', async () => {
        const run = rig();
        run.session.send('go');
        await flush();
        run.event(started('t1', 'a-one'));
        run.event(started('t-send', 'a-one'));
        expect(run.session.runsSubagent('t1')).toBe(true);
        run.event({ type: 'task.done', ref: 't-send', taskId: 'a-one', summary: null, ok: true });
        expect(run.session.runsSubagent('t1')).toBe(false);

        run.event(started('t2', 'a-two'));
        run.event({ type: 'exit', exitCode: 1 });
        run.session.send('again');
        await flush();
        expect(run.session.runsSubagent('t2')).toBe(false);
        await run.session.dispose();
    });

    test('a row without a task id keeps the old mark and refusal', async () => {
        const run = rig();
        run.session.send('go');
        await flush();
        run.event(started('t1', null));
        expect(() => run.session.stopSubagent('t1')).toThrow('A turn is running');
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(run.session.stopSubagent('t1')).toBe('marked');
        expect(row(run.session, 't1')).toMatchObject({ status: 'failed' });
        await run.session.dispose();
    });

    test('a backend that can end the turn of a subagent does so for a row that is stopped and for all of them', async () => {
        const run = rig();
        const asked: Array<readonly string[] | undefined> = [];

        run.backend.stopSubagents = (threadIds) => {
            asked.push(threadIds);

            return threadIds ?? ['thread-2'];
        };

        const notes = () => run.session.thread.list().flatMap((item) => (item.kind === 'note' ? [item.text] : []));

        run.session.send('go');
        await flush();

        for (const [ref, threadId] of [
            ['t1', 'thread-1'],
            ['t2', 'thread-2'],
            ['t3', 'thread-3']
        ]) {
            run.event({ type: 'task.started', ref: ref!, description: ref!, subagentType: null, prompt: null, background: true, threadId });
        }

        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.stopSubagent('t1');
        expect(asked).toEqual([['thread-1']]);
        expect(notes()).toEqual(['"t1" was stopped.']);

        run.session.markSubagentsStopped();
        expect(asked).toEqual([['thread-1'], undefined]);
        expect(['t1', 't2', 't3'].map((ref) => row(run.session, ref)?.status)).toEqual(['failed', 'failed', 'failed']);
        expect(notes().slice(1)).toEqual(['"t2" was stopped.', expect.stringContaining('"t3" was marked as stopped.')]);
        await run.session.dispose();
    });

    test('a backend that answers later which turns it ended has only the rows marked that still run by then', async () => {
        const run = rig();
        const { promise, resolve } = Promise.withResolvers<readonly string[]>();
        run.backend.stopSubagents = () => promise;
        run.session.send('go');
        await flush();

        for (const [ref, threadId] of [
            ['t1', 'thread-1'],
            ['t2', 'thread-2']
        ]) {
            run.event({ type: 'task.started', ref: ref!, description: ref!, subagentType: null, prompt: null, background: true, threadId });
        }

        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.markSubagentsStopped();
        expect(row(run.session, 't1')).toMatchObject({ status: 'running' });

        run.event({ type: 'task.done', ref: 't2', taskId: null, summary: null, ok: true });
        resolve(['thread-1', 'thread-2']);
        await flush();
        expect(row(run.session, 't1')).toMatchObject({ status: 'failed' });
        expect(row(run.session, 't2')).toMatchObject({ status: 'done' });
        expect(run.session.thread.list().at(-1)).toMatchObject({ kind: 'note', text: '"t1" was stopped.' });
        await run.session.dispose();
    });

    test('a subagent the CLI would not stop after all runs again, and can be stopped once more', async () => {
        const run = rig();
        run.backend.stopSubagents = (threadIds) => threadIds ?? ['thread-1'];
        run.session.send('go');
        await flush();
        run.event({ type: 'task.started', ref: 't1', description: 'survey', subagentType: null, prompt: null, background: true, threadId: 'thread-1' });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.markSubagentsStopped();
        run.event({ type: 'stop.refused', taskId: 'thread-1', message: 'the worker is still running' });

        expect(row(run.session, 't1')).toMatchObject({ status: 'running', finishedAt: null });
        expect(row(run.session, 't1')?.stopped).toBeUndefined();
        expect(run.session.thread.list().at(-1)).toMatchObject({
            kind: 'note',
            level: 'warning',
            text: '"survey" could not be stopped and works on: the worker is still running'
        });

        expect(run.session.stopSubagent('t1')).toBe('marked');
        expect(row(run.session, 't1')).toMatchObject({ status: 'failed' });
        await run.session.dispose();
    });
});

describe('a wakeup the CLI scheduled', () => {
    const wakeup = scheduledWakeupId('toolu_w', 61_000);

    const scheduled = async () => {
        const run = rig();
        run.session.send('loop');
        await flush();
        run.event({ type: 'background.started', taskId: wakeup, ref: null, monitor: true, description: 'Scheduled wakeup' });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });

        return run;
    };

    test('holds the process, and its Stop ends the process and keeps the conversation', async () => {
        const run = await scheduled();
        expect(run.session.info.background).toMatchObject([{ id: wakeup, kind: 'monitor', description: 'Scheduled wakeup' }]);
        expect(run.session.relocatable).toBe(false);
        await run.session.stopTask(wakeup);
        expect(run.session.info).toMatchObject({ background: [], running: false });
        expect(run.session.relocatable).toBe(true);
        await run.session.dispose();
    });

    test('its Stop is refused while the process runs other work that would end with it', async () => {
        const run = await scheduled();
        run.event({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'Serve' });
        expect(() => run.session.stopTask(wakeup)).toThrow('still runs other work');
        expect(run.session.info.running).toBe(true);
        await run.session.dispose();
    });
});
