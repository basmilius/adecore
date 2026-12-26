import { describe, expect, test } from 'bun:test';
import { abortedByEnd, abortedByMachine, scheduledWakeupId, type ChatInfo, type ChatItem } from '@adecore/agent-contracts';
import type { BackendChange, BackendEvent, BackendHost, BackendLaunch, ChatBackend, TurnInput } from '../backends/backend.ts';
import { ClaudeProtocol } from '../backends/claude-protocol.ts';
import { CodexBackend } from '../backends/codex-backend.ts';
import { CODEX_REJECTED_HISTORY } from '../backends/codex-protocol.ts';
import { DEFAULT_CODEX_CLIENT } from '../backends/codex-transport.ts';
import { createAntigravityProvider } from '../providers/acp-vendors.ts';
import { playAcpRecording, recordedAnswer, type AcpTimedFrame } from '../testing/fake-acp-capture.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { fakeCodexWith, type FakeCodexOptions } from '../testing/fake-codex.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { claudeProvider, codexProvider } from '../testing/providers.ts';
import { info, flush, rig } from './chat-session.fixture.test.ts';
import { ChatSession, type ChatSessionOptions } from './chat-session.ts';
import agyDaemonWake from './fixtures/antigravity-1.5.15-daemon-wake.json';
import agyMcpTurn from './fixtures/antigravity-1.5.15-mcp-turn.json';

// `reconfigure` is what the backend answers a change it is asked to take in place; absent, it has no such call. `outdated` likewise.
function replacementRig(
    provider = claudeProvider,
    options: Partial<ChatSessionOptions> = {},
    reconfigure?: (change: BackendChange) => boolean | Promise<boolean>,
    outdated?: (change: BackendChange) => boolean
) {
    let folders: readonly string[] = [];
    let failNextStart = false;
    const changes: BackendChange[] = [];

    const instances: {
        launch: BackendLaunch;
        host: BackendHost;
        stopped: boolean;
        sent: TurnInput[];
        requests: Set<string>;
    }[] = [];

    const session = new ChatSession({
        info: { ...info(), provider: provider.kind, selection: provider.catalog.normalize(undefined) },
        env: (account) => ({ PROBE_ACCOUNT: account ?? 'default' }),
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined,
        folders: () => folders,
        ...options,
        provider: {
            ...provider,
            createBackend: (launch, host) => {
                const instance = { launch, host, stopped: false, sent: [] as TurnInput[], requests: new Set<string>() };
                instances.push(instance);
                const fail = failNextStart;
                failNextStart = false;

                const backend: ChatBackend = {
                    get running() {
                        return !instance.stopped;
                    },
                    pid: null,
                    start: () => (fail ? Promise.reject(new Error('replacement cannot start')) : Promise.resolve()),
                    sendTurn: (input) => {
                        instance.sent.push(input);
                    },
                    compact: () => undefined,
                    interrupt: () => host.onEvent({ type: 'turn.done', state: 'aborted', costUsd: 0 }),
                    respondApproval: (requestId) => !instance.stopped && instance.requests.delete(requestId),
                    respondQuestion: (requestId) => !instance.stopped && instance.requests.delete(requestId),
                    stop: () => {
                        instance.stopped = true;
                    },
                    dispose: async () => {
                        instance.stopped = true;
                    },
                    ...(reconfigure
                        ? {
                              reconfigure: async (change: BackendChange) => {
                                  changes.push(change);

                                  return reconfigure(change);
                              }
                          }
                        : {}),
                    ...(outdated ? { outdated } : {})
                };

                return backend;
            }
        }
    });

    const event = (frame: BackendEvent, index = instances.length - 1) => {
        const instance = instances[index]!;

        if (frame.type === 'approval.requested' || frame.type === 'question.requested') {
            instance.requests.add(frame.requestId);
        }

        instance.host.onEvent(frame);
    };

    const agent = () =>
        event({ type: 'task.started', ref: 'agent', taskId: 'native-agent', description: 'Research', subagentType: null, prompt: null, background: true });

    const done = () => event({ type: 'turn.done', state: 'done', costUsd: 0 });

    return {
        session,
        instances,
        changes,
        event,
        agent,
        done,
        setFolders: (value: readonly string[]) => {
            folders = value;
        },
        failNext: () => {
            failNextStart = true;
        }
    };
}

function turnOf(items: readonly ChatItem[], id: string): Extract<ChatItem, { kind: 'turn' }> {
    return items.find((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn' && item.id === id)!;
}

describe('backend replacement with live work', () => {
    for (const change of ['model', 'options', 'mode', 'account', 'auth'] as const) {
        test(`${change} waits for the child, its approval and Claude's final report`, async () => {
            const run = replacementRig();
            run.session.send('start research');
            await flush();
            run.agent();

            run.event({
                type: 'approval.requested',
                requestId: 'permission',
                ref: 'write',
                toolName: 'Write',
                input: {},
                description: null,
                canAllowAlways: false,
                background: true
            });

            if (change === 'auth') {
                run.event({ type: 'turn.done', state: 'error', costUsd: 0, replaceProcess: true });
            } else {
                run.done();
            }

            if (change === 'model') {
                run.session.configure({ selection: { model: 'haiku', options: {} } });
            }

            if (change === 'options') {
                run.session.configure({ selection: { ...run.session.info.selection, options: { ...run.session.info.selection.options, effort: 'low' } } });
            }

            if (change === 'mode') {
                run.session.configure({ runtimeMode: 'auto' });
            }

            if (change === 'account') {
                run.session.setAccount('other');
            }

            const queued = run.session.send('after research', { mentions: ['mention'], skills: ['skill'] });
            expect(queued.queued).toBe(true);
            expect(run.session.info.activeTurnId).toBeNull();
            expect(run.session.info.status).toBe('needs-you');
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            expect(run.session.approve('permission', 'deny')).toBe(true);
            expect(run.session.wake({ text: 'task result', label: 'task result', taskIds: ['task'] })).toBeNull();
            run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Research complete', ok: true });
            expect(run.instances).toHaveLength(1);
            expect(run.session.sendNow(run.session.info.queue![0]!.id)).toBe(true);
            await flush();
            expect(run.instances).toHaveLength(1);
            run.event({ type: 'text.done', ref: 'report', text: 'The research is complete', parentRef: null });
            run.done();
            await flush();
            expect(run.instances).toHaveLength(2);
            expect(run.instances[0]!.stopped).toBe(true);
            const current = run.instances[1]!;
            expect(current.sent).toHaveLength(1);
            expect(current.sent[0]).toMatchObject({ text: 'after research', mentions: ['mention'], skills: ['skill'] });
            expect(run.session.info.activeTurnId).toBe(queued.turnId);
            expect(run.session.thread.find('subagent', (item) => item.toolUseId === 'agent')?.status).toBe('done');
            expect(run.session.thread.pending()).toEqual([]);

            if (change === 'model') {
                expect(current.launch.selection.model).toBe(claudeProvider.catalog.normalize({ model: 'haiku', options: {} }).model);
            }

            if (change === 'options') {
                expect(current.launch.selection.options.effort).toBe('low');
            }

            if (change === 'mode') {
                expect(current.launch.runtimeMode).toBe('auto');
            }

            if (change === 'account') {
                expect(current.launch.env.PROBE_ACCOUNT).toBe('other');
            }

            run.event({ type: 'exit', exitCode: 0 }, 0);
            expect(run.session.info.activeTurnId).toBe(queued.turnId);
            run.done();
            await run.session.dispose();
        });
    }

    test('the backend expires limits on the same clock that schedules their retry', async () => {
        let now = 1000;

        const run = replacementRig(claudeProvider, {
            limitResume: { now: () => now, allowed: () => false, owe: async () => undefined, lapse: async () => undefined, owed: () => false }
        });

        run.session.send('first');
        await flush();
        expect(run.instances[0]!.launch.now?.()).toBe(1000);
        now = 5000;
        expect(run.instances[0]!.launch.now?.()).toBe(5000);
        await run.session.dispose();
    });

    test('a new process starts with the lifetime of the prompt cache the chat last wrote', async () => {
        const run = replacementRig();
        run.session.send('first');
        await flush();
        expect(run.instances[0]!.launch.cacheTtlMs).toBeUndefined();
        run.event({ type: 'session', agentSessionId: 'native-session', model: null });
        run.event({ type: 'usage', cacheTtlMs: 300_000, cacheExpiresAt: 301_000 });
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, replaceProcess: true });
        run.session.send('again');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.launch.cacheTtlMs).toBe(300_000);
        await run.session.dispose();
    });

    test('authentication failure replaces the idle process on the next send and resumes the native session', async () => {
        const run = replacementRig();
        const protocol = new ClaudeProtocol();
        run.session.send('first');
        await flush();
        run.event({ type: 'session', agentSessionId: 'native-session', model: null });
        protocol.handle({ type: 'assistant', error: 'authentication_failed', message: { content: [] } });

        for (const event of protocol.handle({ type: 'result', is_error: true, result: 'Log in again' })) {
            run.event(event);
        }

        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.stopped).toBe(false);
        run.session.send('try with refreshed credentials');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[0]!.stopped).toBe(true);
        expect(run.instances[1]!.launch.resume).toBe('native-session');
        expect(run.instances[1]!.launch.generation).not.toBe(run.instances[0]!.launch.generation);
        run.done();
        run.session.send('one more');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['try with refreshed credentials', 'one more']);
        await run.session.dispose();
    });

    test('a login that no longer works leaves one note that names the account the turn ran under', async () => {
        const run = replacementRig(claudeProvider, { accountLabel: (account) => (account === 'claude_work' ? 'Work' : 'Claude Code') });
        run.session.setAccount('claude_work');
        run.session.send('first');
        await flush();
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, error: 'Failed to authenticate: OAuth token revoked.', signIn: true });

        expect(run.session.thread.list().filter((item) => item.kind === 'note')).toEqual([
            expect.objectContaining({
                level: 'error',
                signIn: { account: 'claude_work' },
                text: 'The login of Work no longer works. Log in again, then send your message again.\n\nFailed to authenticate: OAuth token revoked.'
            })
        ]);
        await run.session.dispose();
    });

    test('a CLI without a login of its own keeps the error of a refused turn as it is', async () => {
        const run = replacementRig({ ...claudeProvider, home: undefined });
        run.session.send('first');
        await flush();
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, error: 'Not allowed.', signIn: true });
        const [note] = run.session.thread.list().filter((item) => item.kind === 'note');
        expect(note).toMatchObject({ text: 'Not allowed.' });
        expect(note).not.toHaveProperty('signIn');
        await run.session.dispose();
    });

    for (const work of ['command', 'workflow'] as const) {
        test(`replacement waits for a ${work} and its native report`, async () => {
            const run = replacementRig();
            run.session.send('start work');
            await flush();

            if (work === 'command') {
                run.event({ type: 'background.started', taskId: 'work', ref: null, monitor: false, description: 'build' });
            } else {
                run.event({ type: 'tool.started', ref: 'work', name: 'Workflow', input: {}, parentRef: null });
                run.event({ type: 'workflow.progress', ref: 'work', workflow: { name: 'Research', taskId: 'work', phases: [], agents: [] } });
                run.event({ type: 'tool.done', ref: 'work', state: 'done', output: 'Workflow launched in background. Task ID: work' });
            }

            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            expect(run.session.send('next').queued).toBe(true);

            if (work === 'command') {
                run.event({ type: 'background.ended', taskId: 'work' });
            } else {
                run.event({ type: 'task.done', ref: 'work', taskId: 'work', summary: 'complete', ok: true });
            }

            await flush();
            expect(run.instances).toHaveLength(1);
            run.event({ type: 'text.done', ref: 'report', text: 'Work complete', parentRef: null });
            run.done();
            await flush();
            expect(run.instances).toHaveLength(2);
            expect(run.instances[1]!.sent[0]?.text).toBe('next');
            await run.session.dispose();
        });
    }

    // Claude Code hands a notification that arrives during a turn to the model with the next tool result, and opens no turn for it.
    for (const toolAfter of [true, false]) {
        test(`work that ends during a turn ${toolAfter ? 'is reported in that turn when a tool call follows' : 'still owes a report turn when no tool call follows'}`, async () => {
            const run = replacementRig();
            run.session.send('start work');
            await flush();
            run.event({ type: 'background.started', taskId: 'work', ref: null, monitor: false, description: 'build' });
            run.event({ type: 'background.ended', taskId: 'work' });

            if (toolAfter) {
                run.event({ type: 'tool.started', ref: 'read', name: 'Read', input: {}, parentRef: null });
                run.event({ type: 'tool.done', ref: 'read', state: 'done', output: 'contents' });
            }

            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            run.session.send('next');
            await flush();
            expect(run.session.owesBackgroundReport).toBe(!toolAfter);
            expect(run.instances).toHaveLength(toolAfter ? 2 : 1);

            if (!toolAfter) {
                run.event({ type: 'text.done', ref: 'report', text: 'The build finished', parentRef: null });
                run.done();
                await flush();
                expect(run.instances).toHaveLength(2);
            }

            expect(run.instances[1]!.sent[0]?.text).toBe('next');
            await run.session.dispose();
        });
    }

    test('a Codex child completion releases the queue without waiting for a native report', async () => {
        const run = replacementRig(codexProvider);
        run.session.send('start research');
        await flush();
        run.agent();
        run.done();
        run.session.configure({ runtimeMode: 'auto' });
        expect(run.session.send('next').queued).toBe(true);
        run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Complete', ok: true });
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent[0]?.text).toBe('next');
        await run.session.dispose();
    });

    test('a child of Claude Code under another provider id holds the queue for the turn the CLI opens about it', async () => {
        const { claudeCode: _claudeCode, ...notClaude } = claudeProvider;

        for (const [provider, waits] of [
            [{ ...claudeProvider, kind: 'anthropic-claude-api' }, true],
            [{ ...notClaude, kind: 'anthropic-claude-api' }, false]
        ] as const) {
            const run = replacementRig(provider);
            run.session.send('start research');
            await flush();
            run.agent();
            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            expect(run.session.send('next').queued).toBe(true);
            run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Complete', ok: true });
            await flush();
            expect(run.instances).toHaveLength(waits ? 1 : 2);

            if (waits) {
                run.event({ type: 'text.delta', ref: 'report', text: 'The research is in.' });
                run.done();
                await flush();
                expect(run.instances).toHaveLength(2);
            }

            expect(run.instances[1]!.sent[0]?.text).toBe('next');
            await run.session.dispose();
        }
    });

    test('switching back to the running selection uses its process while the child continues', async () => {
        const run = replacementRig();
        const original = run.session.info.selection;
        run.session.send('start research');
        await flush();
        run.agent();
        run.done();
        run.session.configure({ selection: { model: 'haiku', options: {} } });
        expect(run.session.send('next').queued).toBe(true);
        run.session.configure({ selection: original });
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.stopped).toBe(false);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['start research', 'next']);
        await run.session.dispose();
    });

    test('each turn keeps the selection it ran on, also a message queued across a change', async () => {
        const run = replacementRig();
        const original = run.session.info.selection;
        run.session.send('first');
        await flush();
        run.session.configure({ selection: { model: 'haiku', options: {} } });
        run.session.send('second');
        run.done();
        await flush();

        const turns = run.session.thread.list().filter((item) => item.kind === 'turn');

        expect(turns.map((turn) => turn.selection)).toEqual([original, run.session.info.selection]);
        expect(run.session.info.selection).not.toEqual(original);
        await run.session.dispose();
    });

    test('work launched after a settings change still holds the next queued message', async () => {
        const run = replacementRig();
        run.session.send('start');
        await flush();
        run.session.configure({ runtimeMode: 'auto' });
        run.session.send('next');
        run.agent();
        run.done();
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.stopped).toBe(false);
        expect(run.session.info.queue?.map((input) => input.text)).toEqual(['next']);
        await run.session.dispose();
    });

    test('ordinary Stop keeps live children and ending the process or Clear explicitly retires them', async () => {
        for (const action of ['stop', 'end', 'clear'] as const) {
            const run = replacementRig();
            run.session.send('start');
            await flush();
            run.agent();
            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            run.session.send('next');

            if (action === 'stop') {
                run.session.cancel();
                expect(run.instances[0]!.stopped).toBe(false);
                expect(run.session.thread.find('subagent', (item) => item.toolUseId === 'agent')?.status).toBe('running');
                expect(run.session.info.queue).toHaveLength(1);
            } else {
                if (action === 'end') {
                    run.session.end('Stopped with its children');
                    expect(run.session.thread.find('subagent', (item) => item.toolUseId === 'agent')?.status).toBe('failed');
                } else {
                    run.session.clear(true);
                    expect(run.session.thread.list()).toEqual([]);
                }

                expect(run.instances[0]!.stopped).toBe(true);
                expect(run.session.info.queue).toEqual([]);
                run.session.send('fresh prompt');
                await flush();
                expect(run.instances[1]!.sent[0]?.text).toBe('fresh prompt');
            }

            await run.session.dispose();
        }
    });

    test('ending the process leaves a note that tells the aborted turn from one a person stopped', async () => {
        const stopped = replacementRig();
        const { turnId } = stopped.session.send('start');
        await flush();
        stopped.session.cancel();
        const stoppedTurn = turnOf(stopped.session.thread.list(), turnId);
        expect(abortedByEnd(stoppedTurn, stopped.session.thread.list())).toBe(false);
        await stopped.session.dispose();

        const ended = replacementRig();
        const second = ended.session.send('start');
        await flush();
        ended.session.end('Stopped with its children');
        const items = ended.session.thread.list();
        const endedTurn = turnOf(items, second.turnId);
        expect(endedTurn).toMatchObject({ state: 'aborted' });
        expect(abortedByEnd(endedTurn, items)).toBe(true);
        expect(abortedByMachine(endedTurn, items)).toBe(false);
        await ended.session.dispose();
    });

    for (const [name, provider] of [
        ['a CLI that compacts with its slash command', claudeProvider],
        ['a CLI that compacts with a call of its own', codexProvider]
    ] as const) {
        test(`compacting on ${name} opens a turn without a message of the person`, async () => {
            const run = replacementRig(provider);
            run.session.send('start');
            await flush();
            run.done();
            run.session.compact();
            await flush();

            const items = run.session.thread.list();

            expect(items.filter((item) => item.kind === 'user')).toHaveLength(1);
            expect(items.filter((item) => item.kind === 'turn')).toHaveLength(2);
            expect(run.instances.flatMap((instance) => instance.sent.map((input) => input.text))).toEqual(['start']);
            expect(run.session.info.activeTurnId).not.toBeNull();
            await run.session.dispose();
        });
    }

    test('native compaction refuses a settings replacement without opening a turn', async () => {
        const run = replacementRig(codexProvider);
        run.session.send('start');
        await flush();
        run.agent();
        run.done();
        run.session.configure({ runtimeMode: 'auto' });
        expect(() => run.session.compact()).toThrow('current work and open requests');
        expect(run.session.info.activeTurnId).toBeNull();
        expect(run.instances[0]!.stopped).toBe(false);
        await run.session.dispose();
    });

    // A change the running process could take in place waits for the same work a restart waits for.
    const handlings = [
        ['replacement', undefined],
        ['an in-place change', () => true]
    ] as const;

    for (const [handling, reconfigure] of handlings) {
        test(`a resume that requires ${handling} keeps live work and its approval`, async () => {
            const run = replacementRig(claudeProvider, {}, reconfigure);
            const { turnId } = run.session.send('start');
            await flush();
            run.agent();

            run.event({
                type: 'approval.requested',
                requestId: 'permission',
                ref: 'write',
                toolName: 'Write',
                input: {},
                description: null,
                canAllowAlways: false,
                background: true
            });

            run.session.configure({ runtimeMode: 'auto' });
            await expect(run.session.resume(turnId, 2, { prompt: 'resume', note: 'Resume', preamble: null })).rejects.toThrow('current work and open requests');
            await flush();
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            expect(run.changes).toEqual([]);
            expect(run.session.approve('permission', 'deny')).toBe(true);
            await run.session.dispose();
        });

        test(`work discovered while preparing a wake for ${handling} keeps requests and an unaccepted durable preamble`, async () => {
            let revealWork = false;

            const run = replacementRig(
                claudeProvider,
                {
                    promptNotes: {
                        next: () => {
                            if (revealWork) {
                                run.agent();

                                run.event({
                                    type: 'approval.requested',
                                    requestId: 'permission',
                                    ref: 'write',
                                    toolName: 'Write',
                                    input: {},
                                    description: null,
                                    canAllowAlways: false,
                                    background: true
                                });
                            }

                            return { shown: [], heard: ['Important context'] };
                        },
                        reset: () => undefined
                    }
                },
                reconfigure
            );

            run.session.send('start');
            await flush();
            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            revealWork = true;
            const wakeId = run.session.wake({ text: 'task result', label: 'Task result', taskIds: ['task'] })!;
            await flush();
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            expect(run.session.thread.get(wakeId)).toMatchObject({ state: 'error', deliveryPending: true });
            expect(run.session.preambles.join('\n')).toContain('Important context');
            expect(run.session.approve('permission', 'deny')).toBe(true);
            run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Complete', ok: true });
            run.event({ type: 'text.done', ref: 'report', text: 'Finished', parentRef: null });
            run.done();
            expect(run.session.thread.get(wakeId)).toMatchObject({ deliveryPending: true });
            expect(run.changes).toEqual([]);
            await run.session.dispose();
        });
    }

    test('a pending native question alone keeps its owner until answered', async () => {
        const run = replacementRig();
        run.session.send('start');
        await flush();
        run.done();

        run.event({
            type: 'question.requested',
            requestId: 'question',
            background: true,
            questions: [{ id: 'file', question: 'Which file?', header: 'File', choices: [], multiSelect: false }]
        });

        run.session.configure({ runtimeMode: 'auto' });
        expect(run.session.send('next').queued).toBe(true);
        expect(run.instances[0]!.stopped).toBe(false);
        expect(run.session.answer('question', { File: 'README.md' })).toBe(true);
        run.event({ type: 'text.done', ref: 'answer', text: 'Finished', parentRef: null });
        run.done();
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.session.thread.pending()).toEqual([]);
        await run.session.dispose();
    });

    for (const change of ['model', 'mode'] as const) {
        test(`withdrawing the last Claude question applies the new ${change} and sends the queued prompt once`, async () => {
            const run = replacementRig();
            const protocol = new ClaudeProtocol();

            const frame = (input: unknown) => {
                for (const event of protocol.handle(input)) {
                    run.event(event, 0);
                }
            };

            run.session.send('start');
            await flush();
            run.done();

            for (const requestId of ['first', 'last']) {
                frame({
                    type: 'control_request',
                    request_id: requestId,
                    request: {
                        subtype: 'can_use_tool',
                        agent_id: 'child',
                        tool_name: 'AskUserQuestion',
                        input: { questions: [{ header: 'File', question: 'Which file?', options: [] }] }
                    }
                });
            }

            run.session.configure(change === 'model' ? { selection: { model: 'haiku', options: {} } } : { runtimeMode: 'auto' });
            const queued = run.session.send('next', { mentions: ['README.md'] });
            expect(queued.queued).toBe(true);
            frame({ type: 'control_cancel_request', request_id: 'first' });
            await flush();
            expect(run.session.thread.pending()).toHaveLength(1);
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            frame({ type: 'control_cancel_request', request_id: 'last' });
            await flush();
            expect(run.session.thread.pending()).toEqual([]);
            expect(run.session.info.queue).toEqual([]);
            expect(run.session.info.activeTurnId).toBe(queued.turnId);
            expect(run.instances).toHaveLength(2);
            expect(run.instances[0]!.stopped).toBe(true);
            expect(run.instances[1]!.launch).toMatchObject({ selection: run.session.info.selection, runtimeMode: run.session.info.runtimeMode });
            expect(run.instances[1]!.sent).toHaveLength(1);
            expect(run.instances[1]!.sent[0]).toMatchObject({ text: 'next', mentions: ['README.md'] });
            frame({ type: 'control_cancel_request', request_id: 'last' });
            run.done();
            await flush();
            expect(run.instances[1]!.sent).toHaveLength(1);
            await run.session.dispose();
        });
    }

    for (const work of ['child', 'workflow', 'command'] as const) {
        test(`request withdrawal waits for the remaining ${work} and Claude report`, async () => {
            const run = replacementRig();
            run.session.send('start');
            await flush();

            if (work === 'child') {
                run.agent();
            } else if (work === 'workflow') {
                run.event({ type: 'tool.started', ref: 'work', name: 'Workflow', input: {}, parentRef: null });
                run.event({ type: 'workflow.progress', ref: 'work', workflow: { name: 'Research', taskId: 'work', phases: [], agents: [] } });
                run.event({ type: 'tool.done', ref: 'work', state: 'done', output: 'Workflow launched in background. Task ID: work' });
            } else {
                run.event({ type: 'background.started', taskId: 'work', ref: null, monitor: false, description: 'build' });
            }

            run.done();
            run.event({ type: 'question.requested', requestId: 'question', background: true, questions: [] });
            run.session.configure({ runtimeMode: 'auto' });
            run.session.send('next');
            run.event({ type: 'request.withdrawn', requestId: 'question' });
            await flush();
            expect(run.session.thread.pending()).toEqual([]);
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            expect(run.session.info.queue?.map((message) => message.text)).toEqual(['next']);

            if (work === 'command') {
                run.event({ type: 'background.ended', taskId: 'work' });
            } else {
                run.event({
                    type: 'task.done',
                    ref: work === 'child' ? 'agent' : 'work',
                    taskId: work === 'child' ? 'native-agent' : 'work',
                    summary: 'Complete',
                    ok: true
                });
            }

            run.event({ type: 'request.withdrawn', requestId: 'question' });
            await flush();
            expect(run.instances).toHaveLength(1);
            expect(run.session.replacementWouldWait).toBe(true);
            run.event({ type: 'text.done', ref: 'report', text: 'Finished', parentRef: null });
            run.done();
            await flush();
            expect(run.instances).toHaveLength(2);
            expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['next']);
            await run.session.dispose();
        });
    }

    for (const pause of ['stop', 'unknown reset'] as const) {
        test(`request withdrawal preserves the queue after ${pause}`, async () => {
            const run = replacementRig();
            run.session.send('start');
            await flush();
            run.event({ type: 'question.requested', requestId: 'question', background: true, questions: [] });
            run.session.configure({ runtimeMode: 'auto' });
            run.session.send('next');

            if (pause === 'stop') {
                run.session.cancel();
            } else {
                run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage' }, error: 'reset unknown' });
            }

            run.event({ type: 'request.withdrawn', requestId: 'question' });
            await flush();
            expect(run.session.thread.pending()).toEqual([]);
            expect(run.session.info.activeTurnId).toBeNull();
            expect(run.session.info.queuePaused).toBe(true);
            expect(run.session.info.queue?.map((message) => message.text)).toEqual(['next']);
            expect(run.instances).toHaveLength(1);
            expect(run.instances[0]!.stopped).toBe(false);
            run.session.sendNow(run.session.info.queue![0]!.id);
            await flush();
            expect(run.instances).toHaveLength(2);
            expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['next']);
            await run.session.dispose();
        });
    }

    test('request withdrawal does not resend a prompt released by switching back to the running mode', async () => {
        const run = replacementRig();
        run.session.send('start');
        await flush();
        run.done();
        run.event({ type: 'question.requested', requestId: 'question', background: true, questions: [] });
        run.session.configure({ runtimeMode: 'auto' });
        expect(run.session.send('next').queued).toBe(true);
        run.session.configure({ runtimeMode: 'supervised' });
        await flush();
        run.event({ type: 'request.withdrawn', requestId: 'question' });
        run.done();
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.stopped).toBe(false);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['start', 'next']);
        expect(run.session.info.queue).toEqual([]);
        await run.session.dispose();
    });

    test('an unexpected exit settles the old owner and leaves the queued prompt for an explicit retry', async () => {
        const run = replacementRig();
        run.session.send('start');
        await flush();
        run.agent();

        run.event({
            type: 'approval.requested',
            requestId: 'permission',
            ref: 'write',
            toolName: 'Write',
            input: {},
            description: null,
            canAllowAlways: false,
            background: true
        });

        run.done();
        run.session.configure({ runtimeMode: 'auto' });
        run.session.send('queued');
        run.event({ type: 'exit', exitCode: 1 });
        await flush();
        expect(run.session.thread.find('subagent', (item) => item.toolUseId === 'agent')?.status).toBe('failed');
        expect(run.session.thread.pending()).toEqual([]);
        expect(run.instances).toHaveLength(1);
        expect(run.session.info.queue?.map((input) => input.text)).toEqual(['queued']);
        run.session.sendNow(run.session.info.queue![0]!.id);
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent[0]?.text).toBe('queued');
        await run.session.dispose();
    });

    test('a replacement that cannot start preserves the completed child and unaccepted preamble', async () => {
        const run = replacementRig(claudeProvider, { preambles: ['Important context'] });
        run.session.send('start');
        await flush();
        run.agent();
        run.done();
        run.session.deliverNote({ noteId: 'context', note: 'New context', preamble: 'Keep this context' });
        run.session.configure({ runtimeMode: 'auto' });
        const queued = run.session.send('next');
        run.failNext();
        run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Complete', ok: true });
        run.event({ type: 'text.done', ref: 'report', text: 'Finished', parentRef: null });
        run.done();
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent).toEqual([]);
        expect(run.session.thread.get(queued.turnId)).toMatchObject({ state: 'error' });
        expect(run.session.preambles.join('\n')).toContain('Keep this context');
        expect(run.session.thread.find('subagent', (item) => item.toolUseId === 'agent')?.status).toBe('done');
        expect(run.session.thread.pending()).toEqual([]);
        await run.session.dispose();
    });

    const wakeup = scheduledWakeupId('toolu_w', 61_000);

    const changes = [
        ['a new process, which ends it', undefined, [], 2],
        ['an in-place change, which keeps it', () => true, [wakeup], 1]
    ] as const;

    for (const [handling, reconfigure, background, processes] of changes) {
        test(`a wakeup the CLI scheduled never holds back a mode change by ${handling}`, async () => {
            const run = replacementRig(claudeProvider, {}, reconfigure);
            run.session.send('loop');
            await flush();
            run.event({ type: 'background.started', taskId: wakeup, ref: null, monitor: true, description: 'Scheduled wakeup' });
            run.done();
            run.session.configure({ runtimeMode: 'auto' });
            run.session.send('next');
            await flush();
            expect(run.instances.flatMap((instance) => instance.sent.map((input) => input.text))).toEqual(['loop', 'next']);
            expect(run.instances).toHaveLength(processes);
            expect((run.session.info.background ?? []).map((task) => task.id)).toEqual([...background]);
            await run.session.dispose();
        });
    }

    test('a wakeup beside a command leaves the report on that command owed', async () => {
        const run = replacementRig();
        run.session.send('loop');
        await flush();
        run.event({ type: 'background.started', taskId: wakeup, ref: null, monitor: true, description: 'Scheduled wakeup' });
        run.event({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'build' });
        run.done();
        run.session.configure({ runtimeMode: 'auto' });
        run.event({ type: 'background.ended', taskId: 'b1' });

        expect(run.session.owesBackgroundReport).toBe(true);
        expect(run.session.send('next').queued).toBe(true);

        run.event({ type: 'text.done', ref: 'report', text: 'Built', parentRef: null });
        run.done();
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['next']);
        await run.session.dispose();
    });

    test('work that ends beside no more than a wakeup owes no report', async () => {
        const run = replacementRig();
        run.session.send('loop');
        await flush();
        run.event({ type: 'background.started', taskId: wakeup, ref: null, monitor: true, description: 'Scheduled wakeup' });
        run.event({ type: 'tool.started', ref: 'ls', name: 'Bash', input: {}, parentRef: null });
        run.event({ type: 'tool.done', ref: 'ls', state: 'done', output: '' });
        run.done();

        expect(run.session.owesBackgroundReport).toBe(false);
        await run.session.dispose();
    });

    test('"always" for a request that does not offer it is an answer for this once', async () => {
        const run = replacementRig();
        run.session.send('ask');
        await flush();
        const request = { type: 'approval.requested', ref: 'ls', toolName: 'Bash', input: {}, description: null } as const;
        run.event({ ...request, requestId: 'once', canAllowAlways: false });
        run.event({ ...request, requestId: 'rule', canAllowAlways: true });
        run.session.approve('once', 'allow-always');
        run.session.approve('rule', 'allow-always');

        expect(run.session.thread.list().flatMap((item) => (item.kind === 'approval' ? [item.decision] : []))).toEqual(['allow', 'allow-always']);
        await run.session.dispose();
    });
});

describe('a Codex send held behind the background work of a thread the API refuses', () => {
    const refused = async (open = (run: ReturnType<typeof replacementRig>): unknown => run.session.send('now the parser')) => {
        const run = replacementRig(codexProvider);
        run.session.send('fix the lexer');
        await flush();
        run.event({ type: 'session', agentSessionId: 'thread-1', model: null });
        run.event({ type: 'text.done', ref: 'reply', text: 'Fixed in lexer.ts.', parentRef: null });
        run.event({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'bun dev' });
        run.done();
        open(run);
        await flush();
        run.event({ type: 'turn.accepted', promptId: run.instances[0]!.sent[1]!.promptId! });
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, code: CODEX_REJECTED_HISTORY, error: 'refused' });
        expect(run.session.info.activeTurnId).not.toBeNull();

        return run;
    };

    test.each([
        ['the process exits', (run: ReturnType<typeof replacementRig>) => run.event({ type: 'exit', exitCode: 1 })],
        ['the host ends it', (run: ReturnType<typeof replacementRig>) => run.session.end('Stopped')],
        [
            'a person stops it and the work ends',
            (run: ReturnType<typeof replacementRig>) => {
                run.session.cancel();
                run.event({ type: 'background.ended', taskId: 'b1' });
            }
        ]
    ])('goes with its turn once %s, and the next message carries the thread to a new session', async (_shape, end) => {
        const run = await refused();
        end(run);
        expect(run.session.info.activeTurnId).toBeNull();

        run.session.send('second');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.launch.resume).toBeNull();
        const [second] = run.instances[1]!.sent;
        expect(second!.text).toBe('second');
        expect(second!.preamble!.split('Fixed in lexer.ts.')).toHaveLength(2);

        run.event({ type: 'session', agentSessionId: 'thread-2', model: null });
        run.done();
        await flush();
        run.session.send('third');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['second', 'third']);
        expect(run.instances[1]!.sent[1]!.preamble).toBeNull();
        expect(run.session.info.agentSessionId).toBe('thread-2');
        await run.session.dispose();
    });

    test('of a turn the host opened makes a message of the person wait with it', async () => {
        const run = await refused((opened) => opened.session.wake({ text: 'A task finished', label: 'Task', taskIds: [] }));
        expect(run.session.send('second').queued).toBe(true);

        run.event({ type: 'background.ended', taskId: 'b1' });
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.session.info.queue ?? []).toEqual([]);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['fix the lexer', 'A task finished']);
        expect(run.instances[1]!.sent.at(-1)!.text).toBe('second');
        expect(run.instances[1]!.sent.map((input) => input.preamble).join('\n')).toContain('Fixed in lexer.ts.');
        await run.session.dispose();
    });
});

describe('a settings change a running process takes in place', () => {
    const haiku = () => claudeProvider.catalog.normalize({ model: 'haiku', options: {} });

    test('reaches the next turn on the same process', async () => {
        const run = replacementRig(claudeProvider, {}, () => true);
        run.session.send('first');
        await flush();
        run.done();
        await flush();
        run.session.configure({ selection: haiku(), runtimeMode: 'auto' });
        run.session.send('second');
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.changes).toEqual([{ selection: haiku(), runtimeMode: 'auto' }]);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first', 'second']);
        await run.session.dispose();
    });

    test('made during a turn waits for it, and the queued message goes out on the changed process', async () => {
        const run = replacementRig(claudeProvider, {}, () => true);
        run.session.send('first');
        await flush();
        run.session.configure({ selection: haiku() });
        expect(run.changes).toEqual([]);
        expect(run.session.send('second').queued).toBe(true);
        run.done();
        await flush();
        expect(run.changes.map((change) => change.selection)).toEqual([haiku()]);
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first', 'second']);
        await run.session.dispose();
    });

    test('one the process refuses starts a new one as before', async () => {
        const run = replacementRig(claudeProvider, {}, () => false);
        run.session.send('first');
        await flush();
        run.done();
        await flush();
        run.session.configure({ selection: haiku() });
        run.session.send('second');
        await flush();
        expect(run.changes).toHaveLength(1);
        expect(run.instances).toHaveLength(2);
        expect(run.instances[0]!.stopped).toBe(true);
        expect(run.instances[1]!.launch.selection).toEqual(haiku());
        expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['second']);
        await run.session.dispose();
    });

    // A process that takes its time to take a change, so the chat can move on while it still does.
    const slowRig = () => {
        const answers: ((took: boolean) => void)[] = [];
        const run = replacementRig(claudeProvider, {}, () => new Promise<boolean>((resolve) => answers.push(resolve)));

        return { ...run, answer: (took: boolean) => answers.shift()!(took) };
    };

    const changing = async (run: ReturnType<typeof slowRig>) => {
        run.session.send('first');
        await flush();
        run.done();
        await flush();
        run.session.configure({ selection: haiku() });
        run.session.send('second');
        await flush();
        expect(run.changes).toHaveLength(1);
    };

    for (const [name, letGo] of [
        ['Stop', (run: ReturnType<typeof slowRig>) => run.session.cancel()],
        ['Clear', (run: ReturnType<typeof slowRig>) => void run.session.clear(true)],
        ['end', (run: ReturnType<typeof slowRig>) => run.session.end('Stopped')],
        ['dispose', (run: ReturnType<typeof slowRig>) => void run.session.dispose()]
    ] as const) {
        for (const took of [true, false]) {
            test(`${name} while the process still takes a change starts nothing once it ${took ? 'took' : 'refused'} it`, async () => {
                const run = slowRig();
                await changing(run);
                letGo(run);
                run.answer(took);
                await flush();
                expect(run.instances).toHaveLength(1);
                expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first']);
                await run.session.dispose();
            });
        }
    }

    test('a second pick while the first is still taken goes on top of it, and the turn runs on the newest', async () => {
        const run = slowRig();
        await changing(run);
        run.session.configure({ runtimeMode: 'auto' });
        run.answer(true);
        await flush();
        expect(run.changes).toEqual([
            { selection: haiku(), runtimeMode: 'supervised' },
            { selection: haiku(), runtimeMode: 'auto' }
        ]);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first']);
        run.answer(true);
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first', 'second']);
        run.done();
        run.session.send('third');
        await flush();
        expect(run.changes).toHaveLength(2);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first', 'second', 'third']);
        await run.session.dispose();
    });

    for (const [name, change] of [
        ['an account', (run: ReturnType<typeof replacementRig>) => run.session.setAccount('other')],
        ['folders', (run: ReturnType<typeof replacementRig>) => run.setFolders(['/extra'])]
    ] as const) {
        test(`a change of ${name} starts a new process without asking the running one`, async () => {
            const run = replacementRig(claudeProvider, {}, () => true);
            run.session.send('first');
            await flush();
            run.done();
            await flush();
            run.session.configure({ selection: haiku() });
            change(run);
            run.session.send('second');
            await flush();
            expect(run.changes).toEqual([]);
            expect(run.instances).toHaveLength(2);
            await run.session.dispose();
        });
    }
});

describe('a process its host calls outdated', () => {
    test('is replaced before the next turn, which resumes the native session', async () => {
        let stale = false;
        const run = replacementRig(
            claudeProvider,
            {},
            () => true,
            () => stale
        );
        run.session.send('first');
        await flush();
        run.event({ type: 'session', agentSessionId: 'native-session', model: null });
        run.done();
        await flush();
        stale = true;
        run.session.send('second');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[0]!.stopped).toBe(true);
        expect(run.instances[1]!.launch.resume).toBe('native-session');
        expect(run.instances[1]!.sent.map((input) => input.text)).toEqual(['second']);
        expect(run.changes).toEqual([]);
        await run.session.dispose();
    });

    test('keeps running while work goes on in it, and the turn is not held back', async () => {
        let stale = false;
        const run = replacementRig(claudeProvider, {}, undefined, () => stale);
        run.session.send('first');
        await flush();
        run.agent();
        run.done();
        await flush();
        stale = true;
        run.session.send('second');
        await flush();
        expect(run.instances).toHaveLength(1);
        expect(run.instances[0]!.sent.map((input) => input.text)).toEqual(['first', 'second']);
        await run.session.dispose();
    });
});

describe('a message sent while a settings change waits', () => {
    const replacingRig = (provider: typeof codexProvider) => {
        let host: BackendHost | null = null;
        const sent: TurnInput[] = [];
        let made = 0;

        const session = new ChatSession({
            info: { ...info(), provider: provider.kind, selection: provider.catalog.normalize(undefined) },
            provider: {
                ...provider,
                createBackend: (_launch, madeHost) => {
                    made += 1;
                    host = madeHost;

                    return {
                        running: true,
                        pid: null,
                        start: () => Promise.resolve(),
                        sendTurn: (input) => {
                            sent.push(input);
                        },
                        compact: () => undefined,
                        interrupt: () => madeHost.onEvent({ type: 'turn.done', state: 'aborted', costUsd: 0 }),
                        respondApproval: () => false,
                        respondQuestion: () => false,
                        stop: () => undefined,
                        dispose: () => Promise.resolve()
                    };
                }
            },
            env: () => ({}),
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        return { session, sent, made: () => made, event: (event: BackendEvent) => host!.onEvent(event) };
    };

    test('goes out on a new CLI once the background work ends, after the person stopped the turn', async () => {
        const run = replacingRig(codexProvider);
        run.session.send('first');
        await flush();
        run.event({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'bun dev' });
        run.session.cancel();
        await flush();
        expect(run.session.info.queuePaused).toBe(true);
        run.session.configure({ runtimeMode: 'auto' });
        run.session.send('second');
        await flush();
        expect(run.session.info.queue?.map((message) => message.text)).toEqual(['second']);

        run.event({ type: 'background.ended', taskId: 'b1' });
        await flush();
        expect(run.made()).toBe(2);
        expect(run.sent.map((input) => input.text)).toEqual(['first', 'second']);
        expect(run.session.info.queue ?? []).toEqual([]);
        await run.session.dispose();
    });

    test('goes out once the turn Claude opens about its background work ends, after the person stopped the turn', async () => {
        const run = replacingRig(claudeProvider);
        run.session.send('first');
        await flush();
        run.event({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'bun dev' });
        run.session.cancel();
        await flush();
        run.session.configure({ runtimeMode: 'auto' });
        run.session.send('second');
        await flush();

        run.event({ type: 'background.ended', taskId: 'b1' });
        run.event({ type: 'text.delta', ref: 'report', text: 'The dev server stopped.' });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(run.made()).toBe(2);
        expect(run.sent.map((input) => input.text)).toEqual(['first', 'second']);
        await run.session.dispose();
    });
});

describe('ids across a restart of the host', () => {
    const codexRig = (chatInfo: ChatInfo, items: ChatItem[]) => {
        let host: BackendHost | null = null;
        const generations: number[] = [];

        const session = new ChatSession({
            info: chatInfo,
            items,
            provider: {
                ...codexProvider,
                createBackend: (launch, madeHost) => {
                    host = madeHost;
                    generations.push(launch.generation);

                    return {
                        running: true,
                        pid: null,
                        start: () => Promise.resolve(),
                        sendTurn: () => undefined,
                        compact: () => undefined,
                        interrupt: () => undefined,
                        respondApproval: () => true,
                        respondQuestion: () => true,
                        stop: () => undefined,
                        dispose: () => Promise.resolve()
                    };
                }
            },
            env: () => ({}),
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        return { session, generations, event: (event: BackendEvent) => host!.onEvent(event) };
    };

    // Codex numbers the requests of every process from 0, and the backend names one after its generation.
    const approval = (generation: number): BackendEvent => ({
        type: 'approval.requested',
        requestId: `${generation}-0`,
        ref: 'call_x',
        toolName: 'Bash',
        input: { command: 'ls' },
        description: null,
        canAllowAlways: false
    });

    test('an approval of a CLI started after a restart lands after the old one and leaves its decision alone', async () => {
        const first = codexRig({ ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined), agentSessionId: 'thread-1' }, []);
        first.session.send('one');
        await flush();
        first.event(approval(first.generations[0]!));
        const oldId = `${first.generations[0]}-0`;
        first.session.approve(oldId, 'allow');
        first.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        await first.session.dispose();

        const second = codexRig(structuredClone(first.session.info), structuredClone(first.session.thread.list()));
        second.session.settleStored(second.session.info.selection, { resumeTurnId: null, reason: null });
        second.session.send('two');
        await flush();
        second.event(approval(second.generations[0]!));
        const newId = `${second.generations[0]}-0`;

        expect(newId).not.toBe(oldId);
        expect(second.session.thread.list().at(-1)).toMatchObject({ kind: 'approval', requestId: newId, decision: 'pending' });
        expect(second.session.thread.get(`approval-${oldId}`)).toMatchObject({ decision: 'allow' });
        await second.session.dispose();
    });
});

describe('the HEAD a turn checkpoint is taken on', () => {
    const diff = { files: [], truncated: false };

    const hosts = (heads: string[] | undefined) => {
        const asked: string[] = [];

        const checkpoints = {
            take: () => Promise.resolve('tree-before'),
            diff: () => Promise.resolve(diff),
            settle: () => Promise.resolve({ diff, after: 'tree-after' }),
            ...(heads === undefined
                ? {}
                : {
                      head: () => {
                          asked.push('head');

                          return Promise.resolve(heads.shift() ?? null);
                      }
                  })
        };

        return { checkpoints, asked };
    };

    const turnOf = (session: ChatSession) => session.thread.list().find((item) => item.kind === 'turn');

    test('is recorded when the turn starts and when it settles', async () => {
        const { checkpoints } = hosts(['head-1', 'head-2']);
        const run = rig({ checkpoints });
        run.session.send('go');
        await flush();
        expect(turnOf(run.session)).toMatchObject({ checkpoint: 'tree-before', checkpointHead: 'head-1' });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(turnOf(run.session)).toMatchObject({ checkpointAfter: 'tree-after', checkpointHeadAfter: 'head-2' });
        await run.session.dispose();
    });

    test('stays absent for a host that cannot read it, and for an unborn branch', async () => {
        const without = rig({ checkpoints: hosts(undefined).checkpoints });
        without.session.send('go');
        await flush();
        without.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(turnOf(without.session)).toMatchObject({ checkpoint: 'tree-before' });
        expect(turnOf(without.session)).not.toHaveProperty('checkpointHead');
        expect(turnOf(without.session)).not.toHaveProperty('checkpointHeadAfter');
        const unborn = rig({ checkpoints: hosts([]).checkpoints });
        unborn.session.send('go');
        await flush();
        expect(turnOf(unborn.session)).not.toHaveProperty('checkpointHead');
        await without.session.dispose();
        await unborn.session.dispose();
    });

    test('dispose waits for a turn that still settles its checkpoint', async () => {
        let finish = () => {};

        const settling = new Promise<{ diff: typeof diff; after: string }>((resolve) => {
            finish = () => resolve({ diff, after: 'tree-after' });
        });

        const run = rig({ checkpoints: { ...hosts(undefined).checkpoints, settle: () => settling } });
        run.session.send('go');
        await flush();
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();

        let disposed = false;

        const disposing = run.session.dispose().then(() => {
            disposed = true;
        });

        await flush();
        expect(disposed).toBe(false);

        finish();
        await disposing;
        expect(turnOf(run.session)).toMatchObject({ checkpointAfter: 'tree-after' });
    });
});

describe('restarting the agent session', () => {
    test('ends the process, forgets what it announced and resumes the conversation in a fresh one', async () => {
        const run = replacementRig();
        run.session.send('first');
        await flush();
        run.event({ type: 'session', agentSessionId: 'agent-session', model: null, slashCommands: ['review'], skills: ['old-skill'] });
        run.done();
        await run.session.restart();
        expect(run.instances[0]!.stopped).toBe(true);
        expect(run.session.info.running).toBe(false);
        expect(run.session.info.skills).toBeUndefined();
        expect(run.session.info.agentSessionId).toBe('agent-session');
        run.session.send('second');
        await flush();
        expect(run.instances).toHaveLength(2);
        expect(run.instances[1]!.launch.resume).toBe('agent-session');
        await run.session.dispose();
    });

    test('is refused while a turn runs or the process holds a background agent', async () => {
        const run = replacementRig();
        run.session.send('first');
        await flush();
        expect(() => run.session.restart()).toThrow(expect.objectContaining({ code: 'chat-busy' }));
        run.agent();
        run.done();
        expect(() => run.session.restart()).toThrow(expect.objectContaining({ code: 'chat-busy' }));
        expect(run.instances[0]!.stopped).toBe(false);
        await run.session.dispose();
    });
});

test('a launch the host fails to prepare ends the opened turn with the reason, and the next message starts again', async () => {
    let broken = true;

    const run = rig({
        instructions: () => {
            if (broken) {
                throw new Error('No space left on device');
            }

            return null;
        }
    });

    expect(() => run.session.send('first')).not.toThrow();
    await flush();
    expect(run.session.info.activeTurnId).toBeNull();
    expect(run.session.thread.list().filter((item) => item.kind === 'turn')).toMatchObject([{ state: 'error' }]);
    expect(JSON.stringify(run.session.thread.list())).toContain('No space left on device');

    broken = false;
    run.session.send('second');
    await flush();
    expect(run.sent.map((input) => input.text)).toEqual(['second']);
    await run.session.dispose();
});

describe('a Codex selection changed in the running app-server', () => {
    const codexRig = (version: string | null, options: FakeCodexOptions = {}) => {
        const requests: { method?: string; params?: Record<string, unknown> }[] = [];
        const program = fakeCodexWith(options);

        const fake = inProcess((io) => {
            const running = program(io);

            return {
                onLine: (line) => {
                    requests.push(JSON.parse(line));
                    running.onLine(line);
                }
            };
        });

        const session = new ChatSession({
            info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
            provider: {
                ...codexProvider,
                createBackend: (launch, host) => new CodexBackend({ ...launch, spawn: fake.spawn }, host, { client: DEFAULT_CODEX_CLIENT, version })
            },
            env: () => ({}),
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        const sent = (method: string) => requests.filter((frame) => frame.method === method).map((frame) => frame.params ?? {});

        // The change comes in while a turn runs, which a person stops before the next message.
        const changeDuringTurn = async (options: Record<string, string | boolean>) => {
            session.send('slow');
            await flush();
            const selection = session.info.selection;
            session.configure({ selection: { ...selection, options: { ...selection.options, ...options } } });
            session.cancel();
            await flush();
            session.send('second');
            await flush();
        };

        return { session, fake, sent, changeDuringTurn };
    };

    test('the Fast tier goes to the thread through thread/settings/update, with no new process', async () => {
        const run = codexRig('0.166.0');

        try {
            await run.changeDuringTurn({ serviceTier: true });
            const threadId = run.sent('turn/start')[0]?.threadId;

            expect(run.fake.started).toHaveLength(1);
            expect(run.sent('thread/settings/update')).toEqual([{ threadId, serviceTier: 'priority' }]);
            expect(run.sent('turn/start').at(-1)).toMatchObject({ threadId, serviceTier: 'priority' });
        } finally {
            await run.session.dispose();
        }
    });

    test('an effort change rides on the next turn/start, also on a Codex of unknown version', async () => {
        const run = codexRig(null);

        try {
            await run.changeDuringTurn({ effort: 'high' });

            expect(run.fake.started).toHaveLength(1);
            expect(run.sent('thread/settings/update')).toEqual([]);
            expect(run.sent('turn/start').map((params) => params.effort)).toEqual(['low', 'high']);
        } finally {
            await run.session.dispose();
        }
    });

    test.each([
        ['refuses thread/settings/update', '0.166.0', { settingsUpdate: false }],
        ['is older than 0.166.0', '0.165.0', {}]
    ] as const)('a tier change on a Codex that %s resumes the thread in a new process', async (_case, version, options) => {
        const run = codexRig(version, options);

        try {
            await run.changeDuringTurn({ serviceTier: true });
            const threadId = run.sent('turn/start')[0]?.threadId;

            expect(run.fake.started).toHaveLength(2);
            expect(run.sent('thread/resume')).toMatchObject([{ threadId, serviceTier: 'priority' }]);
            expect(run.sent('turn/start').at(-1)).toMatchObject({ threadId, serviceTier: 'priority' });
        } finally {
            await run.session.dispose();
        }
    });

    test('the Fast tier picked while a goal works goes to the thread at once, so the next goal turn Codex opens runs on it', async () => {
        const run = codexRig('0.166.0');

        try {
            run.session.send('/goal steps:3');
            await flush();
            await flush();
            expect(run.session.info.goal?.status).toBe('active');
            const selection = run.session.info.selection;
            run.session.configure({ selection: { ...selection, options: { ...selection.options, serviceTier: true } } });
            await flush();

            // The first runs the turn the goal started in, the second the turn Codex opens itself after it.
            for (const _step of [1, 2]) {
                run.fake.started[0]!.runLater();
                await flush();
            }

            const texts = run.session.thread.list().flatMap((item) => (item.kind === 'assistant' ? [item.text] : []));

            expect(run.fake.started).toHaveLength(1);
            expect(run.sent('thread/settings/update')).toMatchObject([{ serviceTier: 'priority' }]);
            expect(texts).toHaveLength(2);
            expect(texts.at(-1)).toBe('goal step 2 on priority');
        } finally {
            await run.session.dispose();
        }
    });
});

test('a message into a turn the CLI said it started settles that turn, whose own end then leaves the message running', async () => {
    const run = replacementRig(codexProvider);
    run.session.send('start');
    await flush();
    run.done();
    run.event({ type: 'turn.started' });
    const agentTurnId = run.session.info.activeTurnId;
    const { turnId } = run.session.send('next');
    await flush();
    run.done();

    expect(agentTurnId).not.toBeNull();
    expect(run.session.thread.get(agentTurnId!)).toMatchObject({ origin: 'agent', state: 'done' });
    expect(run.session.info.activeTurnId).toBe(turnId);
    await run.session.dispose();
});

test('a turn Codex opens itself toward a goal runs in the chat from its turn/started, before its first item', async () => {
    // Codex 0.166.0 sends a goal turn's first item seconds after its `turn/started`; the gate holds back what comes after one.
    let gate: { armed: boolean; closed: boolean; held: unknown[] } = { armed: false, closed: false, held: [] };
    let out: (frame: unknown) => void = () => undefined;

    const fake = inProcess((io) => {
        out = io.out;

        return fakeCodexWith({})({
            ...io,
            out: (frame) => {
                if (gate.closed) {
                    gate.held.push(frame);

                    return;
                }

                io.out(frame);
                gate.closed = gate.armed && typeof frame === 'object' && frame !== null && 'method' in frame && frame.method === 'turn/started';
            }
        });
    });

    const session = new ChatSession({
        info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
        provider: {
            ...codexProvider,
            createBackend: (launch, host) => new CodexBackend({ ...launch, spawn: fake.spawn }, host, { client: DEFAULT_CODEX_CLIENT, version: '0.166.0' })
        },
        env: () => ({}),
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const turns = () => session.thread.list().filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn');

    try {
        session.send('/goal steps:2');
        await flush();
        await flush();
        fake.started[0]!.runLater();
        await flush();
        expect(session.info.activeTurnId).toBeNull();
        gate.armed = true;
        fake.started[0]!.runLater();
        await flush();
        const goalTurn = turns().at(-1)!;

        expect(turns()).toHaveLength(2);
        expect(goalTurn).toMatchObject({ origin: 'agent', state: 'running' });
        expect(session.info).toMatchObject({ activeTurnId: goalTurn.id, status: 'running' });
        expect(session.busy).toBe(true);

        const held = gate.held;
        gate = { armed: false, closed: false, held: [] };

        for (const frame of held) {
            out(frame);
        }

        await flush();
        const answer = session.thread.list().find((item) => item.kind === 'assistant' && item.text === 'goal step 2');

        expect(turns()).toHaveLength(2);
        expect(answer?.turnId).toBe(goalTurn.id);
        expect(session.thread.get(goalTurn.id)).toMatchObject({ state: 'done' });
        expect(session.info.activeTurnId).toBeNull();
    } finally {
        await session.dispose();
    }
});

test("an Antigravity wake after a daemon command ends three seconds after its usage_update, on the chat's clock", async () => {
    const frames = agyDaemonWake.frames as AcpTimedFrame[];
    const handshakeFrames = agyMcpTurn.frames as AcpTimedFrame[];
    const answered = frames.find((entry) => entry.dir !== 'in' && (entry.frame.result as { stopReason?: string } | undefined)?.stopReason !== undefined)!.t;

    const wakeUsage = frames.find(
        (entry) => entry.t > answered && (entry.frame.params as { update?: { sessionUpdate?: string } } | undefined)?.update?.sessionUpdate === 'usage_update'
    )!.t;

    const clock = new ManualClock();

    const player = playAcpRecording(frames, clock, {
        initialize: recordedAnswer(handshakeFrames, 'initialize'),
        'session/new': recordedAnswer(handshakeFrames, 'session/new')
    });

    const provider = createAntigravityProvider();

    const session = new ChatSession({
        info: { ...info(), provider: 'antigravity', runtimeMode: 'full-access', selection: provider.catalog.normalize(undefined) },
        provider,
        clock,
        spawn: inProcess(player.cli).spawn,
        env: () => ({}),
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const turns = () => session.thread.list().filter((item): item is Extract<ChatItem, { kind: 'turn' }> => item.kind === 'turn');

    try {
        session.send('daemons');
        await player.playTo(wakeUsage + 2_999);

        expect(turns()).toMatchObject([{ state: 'done' }, { origin: 'agent', state: 'running' }]);

        await player.playTo(wakeUsage + 3_000);

        expect(turns()).toMatchObject([{ state: 'done' }, { origin: 'agent', state: 'done' }]);
    } finally {
        await session.dispose();
    }
});
