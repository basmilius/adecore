import { describe, expect, test } from 'bun:test';
import { ClaudeProtocol } from '../backends/claude-protocol.ts';
import { flush, rig } from './chat-session.fixture.test.ts';
import monitorCapture from './fixtures/claude-2.1.322-monitor.json';
import monitorTaskStopCapture from './fixtures/claude-2.1.336-monitor-task-stop.json';
import steerLongCommandCapture from './fixtures/claude-2.1.336-steer-long-command.json';

type Frame = Record<string, unknown>;

const frames = monitorCapture.frames as readonly Frame[];
const sessionId = '00000000-0000-4000-8000-000000000001';
const monitorTask = 'b84dsqgc8';

/* Hands every frame to the protocol and what it makes of them to the chat, the way the backend does. */
function replay(run: ReturnType<typeof rig>, protocol: ClaudeProtocol, slice: readonly Frame[]): void {
    for (const frame of slice) {
        for (const event of protocol.handle(frame)) {
            run.event(event);
        }
    }
}

function turnsOf(run: ReturnType<typeof rig>) {
    return run.session.thread.list().filter((item) => item.kind === 'turn');
}

describe('a Monitor that wakes the main agent', () => {
    test('stopped by the agent itself just before its wake turn ends, it ends its row and owes no further wake', async () => {
        const run = rig();
        const protocol = new ClaudeProtocol();
        const firstResult = frames.findIndex((frame) => frame.type === 'result');
        const lineOne = frames.findIndex((frame, index) => index > firstResult && frame.type === 'assistant');
        const wakeResult = frames.findIndex((frame, index) => index > lineOne && frame.type === 'result');

        run.session.send('watch it');
        await flush();
        replay(run, protocol, frames.slice(0, firstResult + 1));
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [{ id: monitorTask }] });

        // The first line wakes the agent, which stops the monitor with TaskStop and ends the turn without another tool call.
        replay(run, protocol, frames.slice(firstResult + 1, lineOne + 1));
        expect(run.session.info.activeTurnId).not.toBeNull();
        replay(run, protocol, [
            {
                type: 'assistant',
                message: {
                    id: 'msg_stop',
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'toolu_stop', name: 'TaskStop', input: { task_id: monitorTask } }]
                },
                parent_tool_use_id: null,
                session_id: sessionId
            },
            { type: 'system', subtype: 'task_updated', task_id: monitorTask, patch: { status: 'killed', end_time: 1 }, session_id: sessionId },
            {
                type: 'system',
                subtype: 'task_notification',
                task_id: monitorTask,
                tool_use_id: 'toolu_015g1cfDAbz7VpacHCiAKLrJ',
                status: 'stopped',
                output_file: '',
                summary: 'Monitor "three lines, 8 seconds apart" stopped',
                session_id: sessionId
            },
            { type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId },
            {
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_stop', content: `Successfully stopped task: ${monitorTask}` }] },
                parent_tool_use_id: null,
                session_id: sessionId
            },
            frames[wakeResult]!
        ]);

        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [] });
        expect(turnsOf(run)).toMatchObject([{ state: 'done' }, { state: 'done' }]);
        expect(run.session.owesBackgroundReport).toBe(false);

        // The task list the CLI sends after it opens nothing and settles nothing twice.
        replay(run, protocol, [{ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId }]);
        expect(turnsOf(run)).toHaveLength(2);
        expect(run.session.owesBackgroundReport).toBe(false);
        await run.session.dispose();
    });

    test('stopped with TaskStop in the turn it woke, as Claude Code 2.1.336 ran it, it leaves no wake owed and the CLI opened none', async () => {
        const recorded = monitorTaskStopCapture.frames as readonly Frame[];
        const run = rig();
        const protocol = new ClaudeProtocol();
        const firstResult = recorded.findIndex((frame) => frame.type === 'result');

        run.session.send('watch it');
        await flush();
        replay(run, protocol, recorded.slice(0, firstResult + 1));
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [{ id: 'bcae4rwe3' }] });

        replay(run, protocol, recorded.slice(firstResult + 1));
        expect(recorded.at(-1)).toMatchObject({ type: 'result', origin: { kind: 'task-notification' } });
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [] });
        expect(turnsOf(run)).toMatchObject([{ state: 'done' }, { state: 'done' }]);
        expect(run.session.owesBackgroundReport).toBe(false);
        await run.session.dispose();
    });
});

describe('two background notifications close together', () => {
    let messages = 0;

    const text = (body: string): Frame => ({
        type: 'assistant',
        message: { id: `msg_${++messages}`, role: 'assistant', content: [{ type: 'text', text: body }] },
        parent_tool_use_id: null,
        session_id: sessionId
    });

    const result = (origin?: { kind: string }): Frame => ({
        type: 'result',
        subtype: 'success',
        is_error: false,
        num_turns: 1,
        total_cost_usd: 0.01,
        ...(origin === undefined ? {} : { origin }),
        session_id: sessionId
    });

    const launch = (taskId: string): Frame[] => [
        {
            type: 'assistant',
            message: {
                id: `msg_${++messages}`,
                role: 'assistant',
                content: [{ type: 'tool_use', id: `toolu_${taskId}`, name: 'Bash', input: { command: `make ${taskId}`, run_in_background: true } }]
            },
            parent_tool_use_id: null,
            session_id: sessionId
        },
        {
            type: 'system',
            subtype: 'task_started',
            task_id: taskId,
            tool_use_id: `toolu_${taskId}`,
            description: `make ${taskId}`,
            task_type: 'local_bash',
            is_backgrounded: true,
            session_id: sessionId
        },
        {
            type: 'user',
            message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: `toolu_${taskId}`, content: `Command running in background with ID: ${taskId}.` }]
            },
            parent_tool_use_id: null,
            session_id: sessionId
        }
    ];

    const ended = (taskId: string): Frame[] => [
        { type: 'system', subtype: 'task_updated', task_id: taskId, patch: { status: 'completed', end_time: 1 }, session_id: sessionId },
        {
            type: 'system',
            subtype: 'task_notification',
            task_id: taskId,
            tool_use_id: `toolu_${taskId}`,
            status: 'completed',
            output_file: '',
            summary: `Background command "make ${taskId}" completed (exit code 0)`,
            session_id: sessionId
        }
    ];

    const wake = (body: string): Frame[] => [text(body), result({ kind: 'task-notification' })];

    const started = async () => {
        const run = rig();
        const protocol = new ClaudeProtocol();
        run.session.send('build both');
        await flush();
        replay(run, protocol, [...launch('b1'), ...launch('b2'), text('both build'), result()]);
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [{ id: 'b1' }, { id: 'b2' }] });

        return { run, protocol };
    };

    const answers = (run: ReturnType<typeof rig>) =>
        run.session.thread
            .list()
            .flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))
            .filter((body) => body.endsWith('passed'));

    const settled = (run: ReturnType<typeof rig>, count: number) => {
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [] });
        expect(turnsOf(run)).toHaveLength(count);
        expect(turnsOf(run).every((turn) => turn.kind === 'turn' && turn.state === 'done' && turn.endedAt !== null)).toBe(true);
        expect(run.session.owesBackgroundReport).toBe(false);
    };

    test('in one batch, both end their rows and each wake the CLI opens is a turn of its own', async () => {
        const { run, protocol } = await started();

        replay(run, protocol, [...ended('b1'), ...ended('b2')]);
        expect(run.session.info.background).toEqual([]);
        expect(run.session.owesBackgroundReport).toBe(true);
        replay(run, protocol, [...wake('b1 passed'), ...wake('b2 passed')]);

        settled(run, 3);
        expect(answers(run)).toEqual(['b1 passed', 'b2 passed']);
        await run.session.dispose();
    });

    test("one between the other's wake turn and the next, both wake turns run and settle once", async () => {
        const { run, protocol } = await started();

        replay(run, protocol, [...ended('b1'), ...wake('b1 passed')]);
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [{ id: 'b2' }] });
        expect(run.session.owesBackgroundReport).toBe(false);
        replay(run, protocol, [...ended('b2')]);
        expect(run.session.owesBackgroundReport).toBe(true);
        replay(run, protocol, [...wake('b2 passed')]);

        settled(run, 3);
        expect(answers(run)).toEqual(['b1 passed', 'b2 passed']);
        await run.session.dispose();
    });

    test('one that lands inside the wake turn of the other still owes the turn that reports on it', async () => {
        const { run, protocol } = await started();

        replay(run, protocol, [...ended('b1'), text('b1 passed'), ...ended('b2'), result({ kind: 'task-notification' })]);
        expect(run.session.info).toMatchObject({ activeTurnId: null, background: [] });
        expect(run.session.owesBackgroundReport).toBe(true);
        replay(run, protocol, [...wake('b2 passed')]);

        settled(run, 3);
        expect(answers(run)).toEqual(['b1 passed', 'b2 passed']);
        await run.session.dispose();
    });
});

test('a command a steer moved to the background keeps its row and its Stop, and its end wakes the agent', async () => {
    const recorded = steerLongCommandCapture.frames as readonly Frame[];
    const command = { task_id: 'br6svq3u6', tool_use_id: 'toolu_013NBeXWacAK6ySwTpDTUjm8' };
    const run = rig();
    const protocol = new ClaudeProtocol();
    const taken = Promise.withResolvers<boolean>();
    const stopped: string[] = [];
    run.backend.steerTurn = () => taken.promise;
    run.backend.stopTask = (taskId) => stopped.push(taskId);

    const result = (origin?: { kind: string }): Frame => ({
        type: 'result',
        subtype: 'success',
        is_error: false,
        num_turns: 1,
        total_cost_usd: 0.01,
        ...(origin === undefined ? {} : { origin }),
        session_id: sessionId
    });

    run.session.send('run the loop');
    await flush();
    const turnId = run.session.info.activeTurnId!;
    replay(run, protocol, recorded.slice(0, recorded.findIndex((frame) => frame.type === 'system') + 1));
    const steering = run.session.sendInput('use the other script', { delivery: 'steer' });
    await flush();

    replay(run, protocol, [
        { type: 'system', subtype: 'task_updated', task_id: command.task_id, patch: { is_backgrounded: true }, session_id: sessionId },
        {
            type: 'user',
            message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: command.tool_use_id, content: 'Command was manually backgrounded by user with ID: br6svq3u6.' }]
            },
            parent_tool_use_id: null,
            session_id: sessionId
        }
    ]);

    taken.resolve(true);
    expect(await steering).toEqual({ queued: false, turnId });
    expect(run.session.info).toMatchObject({ activeTurnId: turnId, queue: [], background: [{ id: command.task_id, kind: 'shell' }] });

    replay(run, protocol, [result()]);
    expect(run.session.info).toMatchObject({ activeTurnId: null, background: [{ id: command.task_id }] });
    await run.session.stopTask(command.task_id);
    expect(stopped).toEqual([command.task_id]);

    replay(run, protocol, [
        { type: 'system', subtype: 'task_updated', task_id: command.task_id, patch: { status: 'completed', end_time: 1 }, session_id: sessionId },
        { type: 'system', subtype: 'task_notification', ...command, status: 'completed', output_file: '', summary: 'slept', session_id: sessionId }
    ]);
    expect(run.session.info.background).toEqual([]);
    expect(run.session.owesBackgroundReport).toBe(true);

    replay(run, protocol, [
        {
            type: 'assistant',
            message: { id: 'msg_wake', role: 'assistant', content: [{ type: 'text', text: 'The loop finished.' }] },
            parent_tool_use_id: null,
            session_id: sessionId
        },
        result({ kind: 'task-notification' })
    ]);
    expect(turnsOf(run)).toMatchObject([{ state: 'done' }, { state: 'done' }]);
    expect(run.session.owesBackgroundReport).toBe(false);
    await run.session.dispose();
});
