import { describe, expect, jest, test } from 'bun:test';
import { scheduledWakeupId, type ChatSubagentItem } from '@adecore/agent-contracts';
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import type { BackendEvent } from '../backends/backend.ts';
import { claudeGoalCheck, claudeGoalFromCommand, ClaudeProtocol } from '../backends/claude-protocol.ts';
import { probeThread } from './chat-session.fixture.test.ts';
import autoFallbackCapture from './fixtures/claude-2.1.285-auto-fallback.json';
import nativeChildrenCapture from './fixtures/claude-2.1.285-native-children.json';
import compactCapture from './fixtures/claude-2.1.285-resume-direct-compact.json';
import resumedTaskCapture from './fixtures/claude-2.1.285-resume-task-notification.json';
import goalCapture from './fixtures/claude-2.1.296-goal.json';
import interimCapture from './fixtures/claude-2.1.318-interim-subagent.json';
import compact319 from './fixtures/claude-2.1.319-resume-direct-compact.json';
import autoBackgroundCapture from './fixtures/claude-2.1.322-auto-background.json';
import foregroundBashCapture from './fixtures/claude-2.1.322-foreground-bash.json';
import informationalCapture from './fixtures/claude-2.1.322-informational.json';
import resumeCostCapture from './fixtures/claude-2.1.322-resume-cost.json';
import textBeforeToolCapture from './fixtures/claude-2.1.322-text-before-tool.json';
import wakeupCapture from './fixtures/claude-2.1.322-wakeup-cron.json';
import advisorCapture from './fixtures/claude-2.1.336-advisor.json';
import { ThreadProjector } from './projector.ts';

const usage = { input_tokens: 8, cache_creation_input_tokens: 2671, cache_read_input_tokens: 24869, output_tokens: 1 };

describe('ClaudeProtocol', () => {
    test("reads the prompt cache's lifetime from each response of the main agent, never from a subagent's", () => {
        let now = 0;
        const protocol = new ClaudeProtocol(null, () => now);
        const cache: Array<{ at: number; event: unknown }> = [];

        for (const [index, frame] of nativeChildrenCapture.frames.entries()) {
            // A clock that moves a second per frame, so each lifetime shows when its request started.
            now = index * 1000;

            for (const event of protocol.handle(frame)) {
                if (event.type === 'usage' && event.cacheTtlMs !== undefined) {
                    cache.push({ at: index, event });
                }
            }
        }

        // The capture runs on a subscription: the main agent writes for an hour, its subagents for five minutes.
        expect(cache.length).toBeGreaterThan(1);
        expect(cache[0]).toEqual({ at: 11, event: { type: 'usage', cacheTtlMs: 3_600_000, cacheExpiresAt: 11_000 + 3_600_000 } });
        expect(
            cache.every(
                ({ at, event }) => JSON.stringify(event) === JSON.stringify({ type: 'usage', cacheTtlMs: 3_600_000, cacheExpiresAt: at * 1000 + 3_600_000 })
            )
        ).toBe(true);
    });

    test('takes the shorter lifetime of a mixed write, keeps it through a response that only read, and names none it does not know', () => {
        let now = 0;
        const protocol = new ClaudeProtocol(null, () => now);

        const start = (id: string, usage: unknown) => protocol.handle({ type: 'stream_event', event: { type: 'message_start', message: { id, usage } } });

        expect(start('msg-1', { cache_creation_input_tokens: 10, cache_read_input_tokens: 0 })).toEqual([]);
        expect(start('msg-2', { cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 }, cache_read_input_tokens: 0 })).toEqual([
            { type: 'usage', cacheTtlMs: 300_000, cacheExpiresAt: 300_000 }
        ]);

        now = 60_000;

        expect(start('msg-3', { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, cache_read_input_tokens: 900 })).toEqual([
            { type: 'usage', cacheTtlMs: 300_000, cacheExpiresAt: 360_000 }
        ]);
        // A response that used no cache at all leaves the cache to go cold when it would have.
        expect(start('msg-4', { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, cache_read_input_tokens: 0 })).toEqual([]);
        // Without partial messages, the first assistant frame of a response stands in for its start.
        now = 90_000;

        const assistant = (id: string) => ({
            type: 'assistant',
            message: { id, content: [], usage: { cache_creation: { ephemeral_1h_input_tokens: 5 }, cache_read_input_tokens: 0 } }
        });

        expect(protocol.handle(assistant('msg-5'))).toContainEqual({ type: 'usage', cacheTtlMs: 3_600_000, cacheExpiresAt: 3_690_000 });
        now = 95_000;
        expect(protocol.handle(assistant('msg-5')).some((event) => event.type === 'usage' && event.cacheTtlMs !== undefined)).toBe(false);
    });

    test('a new process that only reads the cache moves the expiry by the lifetime the chat knew from before', () => {
        const start = (protocol: ClaudeProtocol) =>
            protocol.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1', usage: { cache_read_input_tokens: 900 } } } });

        expect(start(new ClaudeProtocol(null, () => 1000, 300_000))).toEqual([{ type: 'usage', cacheTtlMs: 300_000, cacheExpiresAt: 301_000 }]);
        expect(start(new ClaudeProtocol(null, () => 1000))).toEqual([]);
    });

    test.each(['task-notification', { kind: 'task-notification' }])(
        'a background result with origin %j cannot finish compact or clear its refusal',
        (origin) => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.beginPrompt('compact-prompt');
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 500 } });

            expect(
                protocol.handle({ type: 'result', subtype: 'success', origin, num_turns: 0, total_cost_usd: 0.2 }).some((event) => event.type === 'turn.done')
            ).toBe(false);
            expect(protocol.handle({ type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 1000 } })).toEqual([
                { type: 'compaction', preTokens: 1000 }
            ]);
            expect(
                protocol.handle({
                    type: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    api_error_status: 429,
                    user_message_uuids: ['compact-prompt']
                })
            ).toContainEqual(expect.objectContaining({ type: 'turn.done', promptId: 'compact-prompt', limit: { kind: 'usage', resetsAt: 500000 } }));
        }
    );

    test.each(['overloaded', 'rate_limit', 'authentication_failed'])(
        'a background turn the API refused with %s says nothing of how the person’s own turn fails',
        (error) => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.beginPrompt('mine');
            protocol.handle({ type: 'assistant', error, message: { id: 'm-1', model: '<synthetic>', content: [{ type: 'text', text: 'login!' }] } });
            protocol.handle({ type: 'result', subtype: 'success', is_error: true, origin: { kind: 'task-notification' } });

            const ended = protocol
                .handle({ type: 'result', subtype: 'error_max_turns', is_error: true, user_message_uuids: ['mine'] })
                .find((event) => event.type === 'turn.done');

            expect(ended).toEqual({ type: 'turn.done', promptId: 'mine', state: 'error', costUsd: 0, error: 'The turn ended with error_max_turns' });
        }
    );

    test('the live resumed task result leaves the user prompt pending until its replay and matching result', () => {
        const protocol = new ClaudeProtocol();
        const promptId = resumedTaskCapture.frames[2].uuid;
        protocol.beginPrompt(promptId);
        const events = resumedTaskCapture.frames.flatMap((frame) => protocol.handle(frame));
        expect(events.filter((event) => event.type === 'turn.accepted')).toEqual([{ type: 'turn.accepted', promptId }]);
        expect(events.filter((event) => event.type === 'turn.done')).toEqual([{ type: 'turn.done', promptId, state: 'done', costUsd: 0.0394587 }]);
        expect(events).toContainEqual({ type: 'usage', costUsd: 0.0346902 });
    });

    test('live direct compact after resume ignores the preceding task notification', () => {
        const protocol = new ClaudeProtocol();
        const result = compactCapture.frames.find((frame) => frame.type === 'result' && 'user_message_uuids' in frame);
        const promptId = result!.user_message_uuids![0];
        protocol.beginPrompt(promptId);
        const events = compactCapture.frames.flatMap((frame) => protocol.handle(frame));
        expect(events.filter((event) => event.type === 'turn.done')).toEqual([expect.objectContaining({ promptId, state: 'done' })]);
        expect(events.filter((event) => event.type === 'compaction')).toHaveLength(1);
    });

    test('the sentence before a tool call is assistant text, and a thinking block with only a signature shows nothing', () => {
        const { thread, send } = projectedChat();

        for (const frame of textBeforeToolCapture.frames) {
            send(frame);
        }

        expect(
            thread
                .list()
                .filter((item) => item.kind !== 'turn')
                .map((item) => (item.kind === 'assistant' ? item.text : item.kind))
        ).toEqual(['Ik toon eerst de huidige werkmap.', 'tool', 'Nu draai ik het tweede commando.', 'tool', 'ok']);
    });

    test("a resumed process reports the chat's cost so far, so the total grows and the resumed turn keeps only its own cost", () => {
        const thread = probeThread();
        const projector = new ThreadProjector(thread, { providerName: 'Claude' });

        const run = (generation: number, frames: readonly unknown[]): void => {
            const protocol = new ClaudeProtocol();

            for (const frame of frames) {
                for (const event of protocol.handle(frame)) {
                    projector.project(generation, event);
                }
            }
        };

        run(1, resumeCostCapture.first);
        const before = thread.info.usage.costUsd;
        projector.project(1, { type: 'exit', exitCode: 0 });
        run(2, resumeCostCapture.resumed);
        const turns = thread.list().filter((item) => item.kind === 'turn');

        expect(before).toBe(0.00495971);
        expect(thread.info.usage.costUsd).toBe(0.00880126);
        expect(thread.info.usage.turns).toBe(2);
        expect(turns.map((turn) => turn.state)).toEqual(['done', 'done']);
        expect(turns[0]?.costUsd).toBe(0.00495971);
        // The resumed result's model_usage_since_last_result holds this turn alone.
        expect(turns[1]?.costUsd).toBeCloseTo(0.00384155, 10);
    });

    test('live native children retain nine identities through nesting and SendMessage reuse', () => {
        const protocol = new ClaudeProtocol();
        const thread = probeThread();
        const projector = new ThreadProjector(thread, { providerName: 'Claude' });
        const events = nativeChildrenCapture.frames.flatMap((frame) => protocol.handle(frame));

        for (const event of events) {
            projector.project(1, event);
        }

        const rows = thread.list().filter((item) => item.kind === 'subagent');
        expect(rows).toHaveLength(9);
        expect(new Set(rows.map((item) => item.native?.agentId)).size).toBe(9);
        expect(rows.every((item) => item.status === 'done' && item.model === 'claude-haiku-4-5-20251001')).toBe(true);
        const nested = rows.find((item) => item.summary === 'OCT1-NATIVE-NESTED');
        expect(nested).toBeDefined();
        expect(nested?.parentToolUseId).toBe(rows.find((item) => item.description?.includes('agent 8'))?.toolUseId);

        for (const number of [1, 2]) {
            const reused = rows.find((item) => item.description === `OCT1-NATIVE agent ${number}`);
            expect(reused).toMatchObject({ status: 'done', result: `OCT1-NATIVE-REUSED-${number}` });
        }

        expect(events.filter((event) => event.type === 'task.started')).toHaveLength(11);
        expect(events.filter((event) => event.type === 'task.done')).toHaveLength(11);
    });

    test('matches a normal result by prompt UUID and keeps legacy and genuine background results', () => {
        const protocol = new ClaudeProtocol();
        protocol.beginPrompt('current');
        expect(protocol.handle({ type: 'result', subtype: 'success', user_message_uuids: ['older'] }).some((event) => event.type === 'turn.done')).toBe(false);
        expect(protocol.handle({ type: 'result', subtype: 'success', origin: 'human', user_message_uuids: ['current'] })).toContainEqual(
            expect.objectContaining({ type: 'turn.done', promptId: 'current' })
        );

        protocol.beginPrompt('legacy');
        expect(protocol.handle({ type: 'result', subtype: 'success' })).toContainEqual({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(protocol.handle({ type: 'result', subtype: 'success', origin: { kind: 'task-notification' } })).toContainEqual(
            expect.objectContaining({ type: 'turn.done' })
        );
    });

    for (const [toolName, input] of [
        ['Bash', { command: 'echo test' }],
        ['AskUserQuestion', { questions: [{ question: 'Continue?', header: 'Pick', options: [{ label: 'Continue', description: '' }] }] }]
    ] as const) {
        test(`a late background ${toolName} request waits without opening a main turn`, () => {
            const protocol = new ClaudeProtocol();

            const thread = probeThread({ agentSessionId: 'session' });
            const projector = new ThreadProjector(thread, { providerName: 'Claude' });

            const events = protocol.handle({
                type: 'control_request',
                request_id: 'child-request',
                request: { subtype: 'can_use_tool', tool_name: toolName, input, tool_use_id: 'child-tool', agent_id: 'background-agent' }
            });

            expect(events).toHaveLength(1);

            for (const event of events) {
                projector.project(1, event);
            }

            expect(thread.info).toMatchObject({ status: 'needs-you', activeTurnId: null });
            expect(thread.list().some((item) => item.kind === 'turn')).toBe(false);
            expect(thread.pending()).toHaveLength(1);

            for (const event of protocol.handle({ type: 'control_cancel_request', request_id: 'child-request' })) {
                projector.project(1, event);
            }

            expect(thread.info).toMatchObject({ status: 'idle', activeTurnId: null });
        });
    }

    test('an absent or invalid background agent id leaves a main-chain request unchanged', () => {
        for (const agentId of [undefined, null, '', 1]) {
            const events = new ClaudeProtocol().handle({
                type: 'control_request',
                request_id: 'root-request',
                request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, agent_id: agentId }
            });

            expect(events).toHaveLength(1);
            expect(events[0]).not.toHaveProperty('background');
        }
    });

    test('replays the live Haiku Auto fallback that only the later status frame reveals', () => {
        const protocol = new ClaudeProtocol();
        expect(protocol.handle(autoFallbackCapture.frames[0])[0]).toMatchObject({ type: 'session', effectiveRuntimeMode: 'auto' });
        expect(protocol.handle(autoFallbackCapture.frames[1])).toEqual([
            { type: 'permissions', permissionMode: 'default', effectiveRuntimeMode: 'supervised' }
        ]);
    });

    test('reports the actual init permission mode, including a fallback from Auto', () => {
        for (const [permissionMode, effectiveRuntimeMode] of Object.entries({
            default: 'supervised',
            auto: 'auto',
            acceptEdits: 'auto-accept-edits',
            bypassPermissions: 'full-access'
        })) {
            expect(new ClaudeProtocol().handle({ type: 'system', subtype: 'init', permissionMode })[0]).toMatchObject({ permissionMode, effectiveRuntimeMode });
        }

        expect(new ClaudeProtocol().handle({ type: 'system', subtype: 'init', permissionMode: 'plan' })[0]).toMatchObject({ permissionMode: 'plan' });
        expect(new ClaudeProtocol().handle({ type: 'system', subtype: 'init', permissionMode: 'plan' })[0]).not.toHaveProperty('effectiveRuntimeMode');
    });

    test('the init frame reports the session, and text streams under one ref per block', () => {
        const protocol = new ClaudeProtocol();

        expect(protocol.handle({ type: 'system', subtype: 'init', session_id: 'sid', model: 'm', slash_commands: ['compact'], skills: ['unslop'] })).toEqual([
            { type: 'session', agentSessionId: 'sid', model: 'm', slashCommands: ['compact'], skills: ['unslop'] }
        ]);

        protocol.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } });

        expect(protocol.handle({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } })).toEqual([
            { type: 'thinking.delta', ref: 'msg_1:k0', text: '' }
        ]);
        expect(protocol.handle({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } })).toEqual([
            { type: 'text.delta', ref: 'msg_1:t0', text: '' }
        ]);
        expect(protocol.handle({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'po' } } })).toEqual([
            { type: 'text.delta', ref: 'msg_1:t0', text: 'po' }
        ]);
        expect(
            protocol.handle({
                type: 'stream_event',
                parent_tool_use_id: 'toolu_task',
                event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'x' } }
            })
        ).toEqual([]);

        expect(protocol.handle({ type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'pong' }], usage } })).toEqual([
            { type: 'text.done', ref: 'msg_1:t0', text: 'pong' },
            { type: 'usage', contextTokens: 27548 }
        ]);
    });

    test('an estimate of the thinking is reported without text, and never for a subagent', () => {
        const protocol = new ClaudeProtocol();
        const delta = { type: 'thinking_delta', thinking: '', estimated_tokens: 150 };
        protocol.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } });
        protocol.handle({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });

        expect(protocol.handle({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta } })).toEqual([
            { type: 'thinking.progress', tokens: 150 }
        ]);
        expect(
            protocol.handle({
                type: 'stream_event',
                event: { type: 'content_block_delta', index: 0, delta: { ...delta, thinking: 'hm', estimated_tokens: null } }
            })
        ).toEqual([{ type: 'thinking.delta', ref: 'msg_1:k0', text: 'hm' }]);
        expect(protocol.handle({ type: 'stream_event', parent_tool_use_id: 'toolu_task', event: { type: 'content_block_delta', index: 0, delta } })).toEqual(
            []
        );
    });

    test('a tool call ends the thinking before its input is written', () => {
        const protocol = new ClaudeProtocol();
        protocol.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } } });

        expect(
            protocol.handle({
                type: 'stream_event',
                event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Write', input: {} } }
            })
        ).toEqual([{ type: 'thinking.ended' }]);
    });

    describe('the input of a call while the model writes it', () => {
        const stream = (event: Record<string, unknown>, parent: string | null = null) => ({ type: 'stream_event', parent_tool_use_id: parent, event });
        const start = (index: number, id: string, name: string) =>
            stream({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } });
        const piece = (index: number, text: string, parent: string | null = null) =>
            stream({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: text } }, parent);
        const stop = (index: number) => stream({ type: 'content_block_stop', index });
        const message = (id: string) => stream({ type: 'message_start', message: { id } });

        test('arrives in pieces under the id of its call, and two calls of one message stay apart', () => {
            const protocol = new ClaudeProtocol(null, () => 0, null, true);
            const frames = [
                message('m-1'),
                start(0, 'one', 'Write'),
                piece(0, ''),
                piece(0, '{"a"'),
                start(1, 'two', 'Edit'),
                piece(1, '{"b"'),
                piece(0, ':1}')
            ];

            expect([...frames, stop(0), piece(1, ':2}'), stop(1)].flatMap((frame) => protocol.handle(frame))).toEqual([
                { type: 'thinking.ended' },
                { type: 'input.started', ref: 'one', name: 'Write' },
                { type: 'input.delta', ref: 'one', text: '{"a"' },
                { type: 'thinking.ended' },
                { type: 'input.started', ref: 'two', name: 'Edit' },
                { type: 'input.delta', ref: 'two', text: '{"b"' },
                { type: 'input.delta', ref: 'one', text: ':1}' },
                { type: 'input.ended', ref: 'one', complete: true },
                { type: 'input.delta', ref: 'two', text: ':2}' },
                { type: 'input.ended', ref: 'two', complete: true }
            ]);
        });

        test('leaves out the frames of a subagent', () => {
            const protocol = new ClaudeProtocol(null, () => 0, null, true);
            protocol.handle(message('m-1'));
            protocol.handle(start(0, 'one', 'Write'));

            expect(protocol.handle(piece(0, '{"a"', 'toolu_task'))).toEqual([]);
            expect(protocol.handle(stream({ type: 'content_block_stop', index: 0 }, 'toolu_task'))).toEqual([]);
            expect(protocol.handle(stream({ type: 'message_start', message: { id: 'm-2' } }, 'toolu_task'))).toEqual([]);
        });

        test.each([
            ['the message starts over', message('m-2')],
            ['the turn ends', { type: 'result', subtype: 'error_during_execution', is_error: true }]
        ])('ends incomplete when %s', (_name, frame) => {
            const protocol = new ClaudeProtocol(null, () => 0, null, true);
            protocol.handle(message('m-1'));
            protocol.handle(start(0, 'one', 'Write'));

            expect(protocol.handle(frame)[0]).toEqual({ type: 'input.ended', ref: 'one', complete: false });
            expect(protocol.handle(piece(0, '{"a"'))).toEqual([]);
        });

        test('is the input the captured CLI then calls the tool with', () => {
            const protocol = new ClaudeProtocol(null, () => 0, null, true);
            const written = new Map<string, string>();
            let compared = 0;

            for (const event of nativeChildrenCapture.frames.flatMap((frame) => protocol.handle(frame))) {
                if (event.type === 'input.delta') {
                    written.set(event.ref, (written.get(event.ref) ?? '') + event.text);
                } else if (event.type === 'input.ended') {
                    expect(event.complete).toBe(true);
                } else if (event.type === 'tool.started' && written.has(event.ref)) {
                    // The CLI adds fields of its own to some calls.
                    expect(event.input).toMatchObject(JSON.parse(written.get(event.ref) ?? ''));
                    compared += 1;
                }
            }

            expect(compared).toBeGreaterThan(1);
        });
    });

    test('blocks of a message keep counting while other messages come between, and the counts stay bounded', () => {
        const protocol = new ClaudeProtocol();

        const text = (id: string, parent?: string) =>
            protocol.handle({ type: 'assistant', parent_tool_use_id: parent, message: { id, content: [{ type: 'text', text: id }] } });

        expect(text('long')[0]).toMatchObject({ ref: 'long:t0' });

        for (let i = 0; i < 100; i++) {
            text(`agent-${i}`, 'toolu_task');
        }

        expect(text('long')[0]).toMatchObject({ ref: 'long:t1' });

        for (let i = 0; i < 10_000; i++) {
            text(`msg-${i}`);
            protocol.handle({ type: 'assistant', message: { id: `msg-${i}`, content: [{ type: 'thinking', thinking: 'hm' }] } });
        }

        const counts = protocol as unknown as { frameTextCount: Map<string, number>; frameThinkingCount: Map<string, number> };
        expect(counts.frameTextCount.size).toBeLessThanOrEqual(256);
        expect(counts.frameThinkingCount.size).toBeLessThanOrEqual(256);
    });

    test('a tool call and its result carry the CLI tool use id as the ref', () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'assistant',
                message: { id: 'msg_2', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'date' } }] }
            })
        ).toEqual([{ type: 'tool.started', ref: 'toolu_1', name: 'Bash', input: { command: 'date' }, parentRef: null }]);

        expect(
            protocol.handle({
                type: 'user',
                message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: 'Wed Sep 9', is_error: false }] }
            })
        ).toEqual([{ type: 'tool.done', ref: 'toolu_1', output: 'Wed Sep 9', state: 'done' }]);

        const failed = protocol.handle({
            type: 'user',
            message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [{ type: 'text', text: 'nope' }], is_error: true }] }
        });

        expect(failed).toEqual([{ type: 'tool.done', ref: 'toolu_1', output: 'nope', state: 'error' }]);
    });

    test("a subagent's report comes without the tools-used note and the hand-back frame, and keeps its footer", () => {
        const protocol = new ClaudeProtocol();
        const footer = "\nagentId: a1 (use SendMessage with to: 'a1', summary: 'recap' to continue this agent)\n<usage>subagent_tokens: 10</usage>";
        const note = '<tools-used-before-summary>Read</tools-used-before-summary>\n';
        const frame = '[Subagent hand-back] The text below is the final report of a subagent. The report follows:\n';

        const call = (id: string, name: string, output: string) => {
            protocol.handle({ type: 'assistant', message: { id: `msg_${id}`, content: [{ type: 'tool_use', id, name, input: {} }] } });

            return protocol.handle({ type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content: output }] } });
        };

        expect(call('toolu_a', 'Agent', `${note}\n# Report${footer}`)).toEqual([
            { type: 'tool.done', ref: 'toolu_a', output: `# Report${footer}`, state: 'done' }
        ]);
        expect(call('toolu_b', 'Agent', `${note}${frame}  Functions:\n    - add\n\n  Done.${footer}`)).toEqual([
            { type: 'tool.done', ref: 'toolu_b', output: `Functions:\n  - add\n\nDone.${footer}`, state: 'done' }
        ]);
        expect(call('toolu_c', 'Agent', '  Resumed it\nDone.')).toEqual([{ type: 'tool.done', ref: 'toolu_c', output: '  Resumed it\nDone.', state: 'done' }]);
        expect(call('toolu_d', 'Read', `${note}text`)).toEqual([{ type: 'tool.done', ref: 'toolu_d', output: `${note}text`, state: 'done' }]);
    });

    test('a subagent frame keeps the call that spawned it and reports no context of its own', () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'assistant',
                parent_tool_use_id: 'toolu_task',
                message: {
                    id: 'msg_3',
                    content: [
                        { type: 'text', text: 'inner' },
                        { type: 'tool_use', id: 'toolu_5', name: 'Read', input: {} }
                    ],
                    usage
                }
            })
        ).toEqual([
            { type: 'text.done', ref: 'msg_3:t0', text: 'inner', parentRef: 'toolu_task' },
            { type: 'tool.started', ref: 'toolu_5', name: 'Read', input: {}, parentRef: 'toolu_task' }
        ]);
    });

    test('a subagent frame names its model once, and again only when it changes', () => {
        const protocol = new ClaudeProtocol();

        const frame = (id: string, model: string) => ({ type: 'assistant', parent_tool_use_id: 'toolu_task', message: { id, model, content: [] } });

        expect(protocol.handle(frame('msg_1', 'claude-sonnet-5'))).toEqual([{ type: 'task.model', ref: 'toolu_task', model: 'claude-sonnet-5' }]);
        expect(protocol.handle(frame('msg_2', 'claude-sonnet-5'))).toEqual([]);
        expect(protocol.handle(frame('msg_3', '<synthetic>'))).toEqual([]);
        expect(protocol.handle(frame('msg_4', 'claude-haiku-4-5'))).toEqual([{ type: 'task.model', ref: 'toolu_task', model: 'claude-haiku-4-5' }]);
        // The main agent's model is the chat's own, which the session already names.
        expect(protocol.handle({ type: 'assistant', message: { id: 'msg_5', model: 'claude-opus-5-5', content: [] } })).toEqual([]);
    });

    test('a delegation reports itself as a task, with what it is and what it spends', () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'assistant',
                message: {
                    id: 'msg_4',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_agent',
                            name: 'Agent',
                            input: { description: 'Run sleep', subagent_type: 'general-purpose', prompt: 'sleep 20', run_in_background: true }
                        }
                    ]
                }
            })
        ).toEqual([
            {
                type: 'tool.started',
                ref: 'toolu_agent',
                name: 'Agent',
                input: { description: 'Run sleep', subagent_type: 'general-purpose', prompt: 'sleep 20', run_in_background: true },
                parentRef: null
            }
        ]);

        expect(
            protocol.handle({
                type: 'system',
                subtype: 'task_started',
                task_id: 'a3838cf8b1de992a3',
                tool_use_id: 'toolu_agent',
                description: 'Run sleep',
                subagent_type: 'general-purpose',
                is_backgrounded: true,
                spawn_depth: 1,
                task_type: 'local_agent',
                prompt: 'sleep 20'
            })
        ).toEqual([
            {
                type: 'task.started',
                ref: 'toolu_agent',
                taskId: 'a3838cf8b1de992a3',
                description: 'Run sleep',
                subagentType: 'general-purpose',
                prompt: 'sleep 20',
                background: true,
                depth: 1
            }
        ]);

        expect(
            protocol.handle({
                type: 'system',
                subtype: 'task_progress',
                task_id: 'a3838cf8b1de992a3',
                tool_use_id: 'toolu_agent',
                description: 'Running Sleep for 20 seconds',
                subagent_type: 'general-purpose',
                usage: { total_tokens: 15074, tool_uses: 1, duration_ms: 2575 },
                last_tool_name: 'Bash'
            })
        ).toEqual([
            {
                type: 'task.progress',
                ref: 'toolu_agent',
                taskId: 'a3838cf8b1de992a3',
                summary: 'Running Sleep for 20 seconds',
                lastTool: 'Bash',
                usage: { totalTokens: 15074, toolUses: 1, durationMs: 2575 }
            }
        ]);
    });

    test('progress frames report a description and how long a call has run', () => {
        const protocol = new ClaudeProtocol();

        expect(protocol.handle({ type: 'system', subtype: 'task_started', tool_use_id: 'toolu_2', description: 'Wait a while' })).toEqual([
            { type: 'tool.progress', ref: 'toolu_2', startedAt: null, description: 'Wait a while' }
        ]);

        // A clock that stands still, so the start is exactly thirty seconds back however slow the runner is.
        jest.useFakeTimers();

        try {
            const now = Date.now();
            const [progress] = protocol.handle({ type: 'tool_progress', tool_use_id: 'toolu_2', tool_name: 'Bash', elapsed_time_seconds: 30 });
            expect(progress).toMatchObject({ type: 'tool.progress', ref: 'toolu_2', description: null });
            expect(progress?.type === 'tool.progress' && progress.startedAt).toBe(now - 30_000);
        } finally {
            jest.useRealTimers();
        }

        expect(protocol.handle({ type: 'tool_progress', tool_use_id: 'toolu_2', elapsed_time_seconds: 'soon' })).toEqual([]);
        // A background subagent reports through task_progress instead.
        expect(protocol.handle({ type: 'system', subtype: 'task_progress', tool_use_id: 'toolu_3', description: 'Running Sleep for 20 seconds' })).toEqual([
            { type: 'tool.progress', ref: 'toolu_3', startedAt: null, description: 'Running Sleep for 20 seconds' }
        ]);
    });

    test('a subagent that only waits on its own background work has not settled', () => {
        const protocol = new ClaudeProtocol();
        const notification = {
            type: 'system',
            subtype: 'task_notification',
            task_id: 'a8157591dfd0590ba',
            tool_use_id: 'toolu_agent',
            status: 'completed',
            output_file: '/tmp/tasks/a8157591dfd0590ba.output',
            usage: { total_tokens: 204758, tool_uses: 109, duration_ms: 951475 }
        };

        expect(
            protocol.handle({
                ...notification,
                summary:
                    'This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.'
            })
        ).toEqual([
            {
                type: 'task.progress',
                ref: 'toolu_agent',
                taskId: 'a8157591dfd0590ba',
                summary: null,
                lastTool: null,
                usage: { totalTokens: 204758, toolUses: 109, durationMs: 951475 }
            }
        ]);
        expect(
            protocol.handle({
                ...notification,
                summary:
                    'This agent\'s report was delivered to you as a message from "a81" (its SubagentHandback call). Read it there; it is not repeated here.'
            })
        ).toMatchObject([{ type: 'task.done', summary: null, ok: true }]);
        expect(protocol.handle({ ...notification, summary: 'All fixed.' })).toEqual([
            {
                type: 'task.done',
                ref: 'toolu_agent',
                taskId: 'a8157591dfd0590ba',
                summary: 'All fixed.',
                ok: true,
                usage: { totalTokens: 204758, toolUses: 109, durationMs: 951475 },
                outputFile: '/tmp/tasks/a8157591dfd0590ba.output'
            }
        ]);
    });

    test('a live subagent that stops while its own background work runs stays running until its last run ends', () => {
        const protocol = new ClaudeProtocol();
        const thread = probeThread();
        const projector = new ThreadProjector(thread, { providerName: 'Claude' });
        const frames = interimCapture.frames as ReadonlyArray<Record<string, unknown>>;
        // Claude Code 2.1.318 names a stop only through the subagent's own last line, never as an interim one.
        const isStop = (frame: Record<string, unknown>, summary: string): boolean => frame.subtype === 'task_notification' && frame.summary === summary;
        const firstStop = frames.findIndex((frame) => isStop(frame, 'INTERIM-WAITING'));
        const events: BackendEvent[] = [];

        const replay = (from: number, to: number): void => {
            for (const frame of frames.slice(from, to)) {
                for (const event of protocol.handle(frame)) {
                    events.push(event);
                    projector.project(1, event);
                }
            }
        };

        const subagent = (): ChatSubagentItem | undefined => thread.list().find((item): item is ChatSubagentItem => item.kind === 'subagent');

        replay(0, firstStop + 1);
        expect(subagent()?.status).toBe('running');

        // Its last task ending settles it for a moment; the run the CLI wakes it for takes it up again.
        const lastRun = frames.findLastIndex((frame) => frame.subtype === 'task_started' && frame.task_type === 'local_agent');
        replay(firstStop + 1, lastRun + 1);
        expect(subagent()?.status).toBe('running');

        replay(lastRun + 1, frames.length);
        const settled = events.filter((event) => event.type === 'task.done' && event.taskId === subagent()?.native?.agentId);
        expect(settled.at(-1)).toEqual(expect.objectContaining({ summary: 'INTERIM-FINISHED', ok: true }));
        expect(subagent()?.status).toBe('done');
        expect(subagent()?.summary).toBe('INTERIM-FINISHED');
    });

    test("ends a subagent's own background work on its notification, so none stays running", () => {
        const protocol = new ClaudeProtocol();
        const thread = probeThread();
        const projector = new ThreadProjector(thread, { providerName: 'Claude' });
        const frames = interimCapture.frames as ReadonlyArray<Record<string, unknown>>;
        const owned = new Set(frames.filter((frame) => frame.owned_by_subagent === true).map((frame) => frame.task_id as string));
        const running = new Set<string>();
        const atNotification: Array<{ taskId: string; stillRunning: boolean; subagent: string | undefined }> = [];

        for (const frame of frames) {
            for (const event of protocol.handle(frame)) {
                projector.project(1, event);

                if (event.type === 'background.started') {
                    running.add(event.taskId);
                } else if (event.type === 'background.ended') {
                    running.delete(event.taskId);
                }
            }

            if (frame.subtype === 'task_notification' && owned.has(frame.task_id as string)) {
                const subagent = thread.list().find((item): item is ChatSubagentItem => item.kind === 'subagent');
                atNotification.push({ taskId: frame.task_id as string, stillRunning: running.has(frame.task_id as string), subagent: subagent?.status });
            }
        }

        /*
         * Claude Code 2.1.318 wakes the subagent for these, never the main agent. The last one ends while the
         * subagent rests between runs, so the chat waits for a report from the main agent; the turn the
         * subagent's own last notification opens is that report.
         */
        expect(owned).toEqual(new Set(['bbnj1hc9l', 'bs7m1556x']));
        expect(atNotification).toEqual([
            { taskId: 'bs7m1556x', stillRunning: false, subagent: 'running' },
            { taskId: 'bbnj1hc9l', stillRunning: false, subagent: 'done' }
        ]);
        expect(frames.at(-1)).toMatchObject({ type: 'result', origin: { kind: 'task-notification' } });
        expect(running.size).toBe(0);
    });

    test('a subagent that stopped with work of its own running settles once that work ends without waking it', () => {
        const protocol = new ClaudeProtocol();
        const child = { task_id: 'bchild', parent_task_id: 'aagent', task_type: 'local_bash' };
        const interim = {
            type: 'system',
            subtype: 'task_notification',
            task_id: 'aagent',
            tool_use_id: 'toolu_agent',
            status: 'completed',
            output_file: '/tmp/tasks/aagent.output',
            summary: 'Agent "Review" is waiting on its own background work',
            usage: { total_tokens: 900, tool_uses: 4, duration_ms: 12000 }
        };
        const settled: BackendEvent = {
            type: 'task.done',
            ref: 'toolu_agent',
            taskId: 'aagent',
            summary: 'Agent "Review" is waiting on its own background work',
            ok: true,
            usage: { totalTokens: 900, toolUses: 4, durationMs: 12000 },
            outputFile: '/tmp/tasks/aagent.output'
        };

        protocol.handle({
            type: 'system',
            subtype: 'task_started',
            task_id: 'aagent',
            tool_use_id: 'toolu_agent',
            task_type: 'local_agent',
            is_backgrounded: true,
            run_id: 'run-1'
        });
        protocol.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'aagent', task_type: 'local_agent' }, child] });
        protocol.handle({ type: 'system', subtype: 'task_updated', task_id: 'aagent', patch: { status: 'completed' } });
        expect(protocol.handle(interim).map((event) => event.type)).toEqual(['task.progress']);
        protocol.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [child] });

        // The child's own notification goes to the main agent, so the subagent never runs again.
        expect(protocol.handle({ type: 'system', subtype: 'task_updated', task_id: 'bchild', patch: { status: 'completed' } })).toContainEqual(settled);
        expect(protocol.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })).toEqual([]);

        const listed = new ClaudeProtocol();
        listed.handle({
            type: 'system',
            subtype: 'task_started',
            task_id: 'aagent',
            tool_use_id: 'toolu_agent',
            task_type: 'local_agent',
            is_backgrounded: true,
            run_id: 'run-1'
        });
        listed.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'aagent', task_type: 'local_agent' }, child] });
        listed.handle(interim);
        expect(listed.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })).toEqual([settled]);

        const killed = new ClaudeProtocol();
        killed.handle({ type: 'system', subtype: 'background_tasks_changed', tasks: [child] });
        killed.handle(interim);
        expect(killed.handle({ type: 'system', subtype: 'task_updated', task_id: 'aagent', patch: { status: 'killed' } })).toEqual([{ ...settled, ok: false }]);
        expect(killed.handle({ type: 'system', subtype: 'task_updated', task_id: 'bchild', patch: { status: 'killed' } })).toEqual([]);
    });

    test('a notification of the run before leaves a subagent that was started again at work', () => {
        const chat = projectedChat();

        const send = (subtype: string, runId: string, extra: Record<string, unknown> = {}) => {
            chat.send({ type: 'system', subtype, task_id: 'aagent', tool_use_id: 'toolu_agent', run_id: runId, ...extra });

            return chat.thread.find('subagent', (item) => item.toolUseId === 'toolu_agent');
        };

        const start = { task_type: 'local_agent', is_backgrounded: true };
        const end = { status: 'completed', output_file: '' };
        send('task_started', '0mw2nt1tt-5d43c3d1', start);
        send('task_started', '0mw2nt2aa-11111111', start);
        expect(send('task_updated', '0mw2nt1tt-5d43c3d1', { patch: { status: 'completed' } })?.status).toBe('running');
        expect(send('task_notification', '0mw2nt1tt-5d43c3d1', { ...end, summary: 'First round' })).toMatchObject({ status: 'running', summary: null });
        expect(send('task_notification', '0mw2nt2aa-11111111', { ...end, summary: 'Second round' })).toMatchObject({ status: 'done', summary: 'Second round' });
    });

    // The frames as Claude Code 2.1.336 builds them and the Agent SDK 0.3.354 types them; none of our recordings holds one yet.
    describe('a skill that runs in an agent of its own', () => {
        const chat = () => {
            const { thread, send } = projectedChat();
            const rows = () => thread.list().filter((item): item is ChatSubagentItem => item.kind === 'subagent');

            return { thread, send, rows };
        };

        const started = (taskId: string, extra: Record<string, unknown> = {}) => ({
            type: 'system',
            subtype: 'task_started',
            task_id: taskId,
            run_id: 'run-1',
            task_type: 'local_agent',
            description: '/audit',
            subagent_type: 'general-purpose',
            prompt: 'Audit the folder',
            is_backgrounded: false,
            spawn_depth: 1,
            ...extra
        });

        const assistant = (taskId: string, id: string, content: unknown) => ({
            type: 'assistant',
            parent_tool_use_id: 'forked-command-audit',
            agent_id: taskId,
            message: { id, model: 'claude-opus-5', content: [content] }
        });

        test('shows as a subagent with its commands and its text, and settles on its notification', () => {
            const { thread, send, rows } = chat();
            send(started('askill1', { skip_transcript: true, ambient: true }));
            expect(rows()).toMatchObject([
                {
                    toolUseId: 'askill1',
                    description: '/audit',
                    prompt: 'Audit the folder',
                    status: 'running',
                    background: false,
                    native: { agentId: 'askill1' }
                }
            ]);

            send(assistant('askill1', 'm1', { type: 'tool_use', id: 'toolu_ls', name: 'Bash', input: { command: 'ls' } }));
            send(assistant('askill1', 'm2', { type: 'text', text: 'Nothing is wrong.' }));
            expect(thread.list().filter((item) => 'parentToolUseId' in item && item.parentToolUseId === 'askill1')).toMatchObject([
                { kind: 'tool', name: 'Bash' },
                { kind: 'assistant', text: 'Nothing is wrong.' }
            ]);

            send({
                type: 'system',
                subtype: 'task_notification',
                task_id: 'askill1',
                run_id: 'run-1',
                status: 'completed',
                output_file: '',
                summary: '/audit'
            });
            expect(rows()).toMatchObject([{ status: 'done', result: 'Nothing is wrong.', model: 'claude-opus-5' }]);
        });

        test('gets a row per run, also when the same skill runs twice', () => {
            const { send, rows } = chat();

            for (const taskId of ['askill1', 'askill2']) {
                send(started(taskId));
                send(assistant(taskId, taskId, { type: 'text', text: `From ${taskId}` }));
                send({ type: 'system', subtype: 'task_notification', task_id: taskId, status: 'completed', output_file: '', summary: '/audit' });
            }

            expect(rows().map((item) => item.result)).toEqual(['From askill1', 'From askill2']);
        });

        test('takes its row up again when a later process wakes it', () => {
            const { send, rows } = chat();
            send(started('askill1', { is_backgrounded: true }));
            send({ type: 'system', subtype: 'task_notification', task_id: 'askill1', run_id: 'run-1', status: 'completed', output_file: '', summary: 'Done' });
            send(started('askill1', { run_id: 'run-2', is_backgrounded: true }), 2);
            expect(rows()).toMatchObject([{ status: 'running', finishedAt: null }]);
        });

        test('counts as background work once the CLI moves it there halfway', () => {
            const { send, rows } = chat();
            send(started('askill1'));
            const [before] = rows();
            send({ type: 'system', subtype: 'task_updated', task_id: 'askill1', patch: { is_backgrounded: true } });
            expect(rows()).toEqual([{ ...before!, background: true }]);
        });

        test('is told apart from the chat itself, which runs as an agent too once it is sent to the background', () => {
            const { send, rows } = chat();
            send(started('smain', { subagent_type: 'main-session', is_backgrounded: true }));
            expect(rows()).toEqual([]);
        });
    });

    test('a task notification carries what the background task came to', () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'system',
                subtype: 'task_notification',
                task_id: 'a3838cf8b1de992a3',
                tool_use_id: 'toolu_agent',
                status: 'completed',
                output_file: '/tmp/tasks/a3838cf8b1de992a3.output',
                summary: 'slept',
                usage: { total_tokens: 16464, tool_uses: 1, duration_ms: 24235 }
            })
        ).toEqual([
            {
                type: 'task.done',
                ref: 'toolu_agent',
                taskId: 'a3838cf8b1de992a3',
                summary: 'slept',
                ok: true,
                usage: { totalTokens: 16464, toolUses: 1, durationMs: 24235 },
                outputFile: '/tmp/tasks/a3838cf8b1de992a3.output'
            }
        ]);
        expect(protocol.handle({ type: 'system', subtype: 'task_notification', task_id: 't', status: 'failed', summary: 'no luck' })).toEqual([
            { type: 'task.done', ref: null, taskId: 't', summary: 'no luck', ok: false, usage: null, outputFile: null }
        ]);
        // Claude Code 2.1.273 says `stopped` for a task that was killed, with its own id and nothing it wrote.
        expect(
            protocol.handle({
                type: 'system',
                subtype: 'task_notification',
                task_id: 'a91114f36f4c6b0ef',
                tool_use_id: 'toolu_01GNbHkKfS9B2cD6q6SRC9cQ',
                status: 'stopped',
                output_file: '',
                summary: 'Merge-readiness review',
                skip_transcript: false
            })
        ).toEqual([
            {
                type: 'task.done',
                ref: 'toolu_01GNbHkKfS9B2cD6q6SRC9cQ',
                taskId: 'a91114f36f4c6b0ef',
                summary: 'Merge-readiness review',
                ok: false,
                stopped: true,
                usage: null,
                outputFile: null
            }
        ]);
    });

    test('a permission request waits for an answer and its response carries the suggested rule', () => {
        const protocol = new ClaudeProtocol();
        const suggestions: PermissionUpdate[] = [
            { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'date:*' }], behavior: 'allow', destination: 'localSettings' }
        ];

        expect(
            protocol.handle({
                type: 'control_request',
                request_id: 'r1',
                request: {
                    subtype: 'can_use_tool',
                    tool_name: 'Bash',
                    input: { command: 'date' },
                    tool_use_id: 'toolu_9',
                    description: 'Run a command',
                    permission_suggestions: suggestions
                }
            })
        ).toEqual([
            {
                type: 'approval.requested',
                requestId: 'r1',
                ref: 'toolu_9',
                toolName: 'Bash',
                input: { command: 'date' },
                description: 'Run a command',
                canAllowAlways: true,
                allowAlways: { label: 'Allow with these rules', description: JSON.stringify(suggestions, null, 2) }
            }
        ]);

        expect(protocol.approvalResponse('nope', 'allow')).toBeNull();
        expect(protocol.approvalResponse('r1', 'allow-always')).toEqual({
            behavior: 'allow',
            updatedInput: { command: 'date' },
            toolUseID: 'toolu_9',
            updatedPermissions: suggestions
        });
        expect(protocol.approvalResponse('r1', 'allow')).toBeNull();
    });

    test('a permission request says why it asks, without the terminal colors around it', () => {
        const protocol = new ClaudeProtocol();

        const ask = (requestId: string, reason: string) =>
            protocol.handle({
                type: 'control_request',
                request_id: requestId,
                request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: '/etc/hosts' }, tool_use_id: 'toolu_1', decision_reason: reason }
            })[0];

        expect(ask('r1', '\u001b[33mPath is outside allowed working directories\u001b[39m\n')).toMatchObject({
            type: 'approval.requested',
            reason: 'Path is outside allowed working directories'
        });
        expect(ask('r2', ' ')).not.toHaveProperty('reason');
    });

    test('a request the CLI lets no rule follow from offers none, and never saves one', () => {
        const protocol = new ClaudeProtocol();

        const events = protocol.handle({
            type: 'control_request',
            request_id: 'r1',
            request: {
                subtype: 'can_use_tool',
                tool_name: 'Bash',
                input: { command: 'date' },
                tool_use_id: 'toolu_1',
                permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash' }] }],
                suppress_always_allow_rule: true
            }
        });

        expect(events[0]).toMatchObject({ canAllowAlways: false });
        expect(events[0]).not.toHaveProperty('allowAlways');
        const response = protocol.approvalResponse('r1', 'allow-always');
        expect(response).toMatchObject({ behavior: 'allow' });
        expect(response).not.toHaveProperty('updatedPermissions');
    });

    test('servers that failed to start or need a login are named together, and said again only when more fail', () => {
        const protocol = new ClaudeProtocol();

        const start = (...mcp_servers: unknown[]) =>
            protocol.handle({ type: 'system', subtype: 'init', session_id: 's', mcp_servers }).filter((event) => event.type === 'mcp.unavailable');

        const first = [
            { name: 'files', status: 'connected' },
            { name: 'tracker', status: 'needs-auth', source: 'user' },
            { name: 'search', status: 'failed' },
            { name: 'unused', status: 'disabled' }
        ];

        const servers = [
            { name: 'tracker', needsLogin: true },
            { name: 'search', needsLogin: false }
        ];

        expect(start(...first, { name: 'slow', status: 'pending' })).toEqual([{ type: 'mcp.unavailable', servers }]);
        expect(start(...first, { name: 'slow', status: 'connected' })).toEqual([]);
        expect(start(...first, { name: 'slow', status: 'failed' })).toEqual([
            { type: 'mcp.unavailable', servers: [...servers, { name: 'slow', needsLogin: false }] }
        ]);
    });

    test('a server that connected after it failed leaves the list', () => {
        const protocol = new ClaudeProtocol();

        const start = (search: string, slow: string) =>
            protocol
                .handle({
                    type: 'system',
                    subtype: 'init',
                    session_id: 's',
                    mcp_servers: [
                        { name: 'search', status: search },
                        { name: 'slow', status: slow }
                    ]
                })
                .filter((event) => event.type === 'mcp.unavailable');

        start('failed', 'pending');
        expect(start('connected', 'failed')).toEqual([{ type: 'mcp.unavailable', servers: [{ name: 'slow', needsLogin: false }] }]);
        expect(start('connected', 'connected')).toEqual([{ type: 'mcp.unavailable', servers: [] }]);
        expect(start('connected', 'connected')).toEqual([]);
    });

    test('a claude.ai connector nobody logged in to is left out, one that failed is not', () => {
        const events = new ClaudeProtocol().handle({
            type: 'system',
            subtype: 'init',
            session_id: 's',
            mcp_servers: [
                { name: 'claude.ai Google Drive', status: 'needs-auth', source: 'claudeai' },
                { name: 'claude.ai Figma', status: 'needs-auth' },
                { name: 'claude.ai Linear', status: 'failed', source: 'claudeai' },
                { name: 'claude.ai mirror', status: 'needs-auth', source: 'user' }
            ]
        });

        expect(events.filter((event) => event.type === 'mcp.unavailable')).toEqual([
            {
                type: 'mcp.unavailable',
                servers: [
                    { name: 'claude.ai Linear', needsLogin: false },
                    { name: 'claude.ai mirror', needsLogin: true }
                ]
            }
        ]);
    });

    test('a decline carries the reason the person typed', () => {
        const protocol = new ClaudeProtocol();

        protocol.handle({
            type: 'control_request',
            request_id: 'r2',
            request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, tool_use_id: 'toolu_1' }
        });

        expect(protocol.approvalResponse('r2', 'deny', 'stepping away')).toMatchObject({
            behavior: 'deny',
            message: 'The user declined this tool call and said:\nstepping away'
        });
    });

    test('a decline without a reason keeps the plain refusal', () => {
        const protocol = new ClaudeProtocol();

        protocol.handle({
            type: 'control_request',
            request_id: 'r2',
            request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, tool_use_id: 'toolu_1' }
        });

        expect(protocol.approvalResponse('r2', 'deny', '  ')).toMatchObject({
            behavior: 'deny',
            message: 'The user declined this action'
        });
    });

    test('AskUserQuestion becomes a question, answered by id and sent back keyed by text', () => {
        const protocol = new ClaudeProtocol();

        const events = protocol.handle({
            type: 'control_request',
            request_id: 'q1',
            request: {
                subtype: 'can_use_tool',
                tool_name: 'AskUserQuestion',
                input: { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: 'first' }], multiSelect: true }] },
                tool_use_id: 'toolu_q'
            }
        });

        expect(events).toEqual([
            {
                type: 'question.requested',
                requestId: 'q1',
                questions: [{ id: '0', header: 'Pick', question: 'Which one?', choices: [{ label: 'A', description: 'first' }], multiSelect: true }]
            }
        ]);
        expect(protocol.questionResponse('q1', { '0': 'A' })).toMatchObject({
            behavior: 'allow',
            updatedInput: { answers: { 'Which one?': 'A' } },
            toolUseID: 'toolu_q'
        });
    });

    test('a canceled request is taken back', () => {
        const protocol = new ClaudeProtocol();
        protocol.handle({ type: 'control_request', request_id: 'r3', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: {} } });
        expect(protocol.handle({ type: 'control_cancel_request', request_id: 'r3' })).toEqual([{ type: 'request.withdrawn', requestId: 'r3' }]);
        expect(protocol.approvalResponse('r3', 'allow')).toBeNull();
    });

    test("a background agent's request outlives the result, and a decline turns it down under the agent's own call", () => {
        const protocol = new ClaudeProtocol();

        protocol.handle({
            type: 'control_request',
            request_id: 'r4',
            request: {
                subtype: 'can_use_tool',
                tool_name: 'AskUserQuestion',
                input: { questions: [{ question: 'Which?', options: [] }] },
                tool_use_id: 'toolu_q',
                agent_id: 'a-1'
            }
        });

        protocol.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 });

        expect(protocol.declineResponse('r4', 'The user stopped the turn')).toEqual({
            behavior: 'deny',
            message: 'The user stopped the turn',
            toolUseID: 'toolu_q'
        });
        expect(protocol.declineResponse('r4', 'again')).toBeNull();
    });

    test('the result frame ends the turn with the cost, and the window it reports is left alone', () => {
        const protocol = new ClaudeProtocol();
        protocol.handle({ type: 'system', subtype: 'init', session_id: 'sid', model: 'm' });

        // `modelUsage.contextWindow` is the model's maximum even on a run without `[1m]`, so nothing reads it.
        expect(
            protocol.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.02, modelUsage: { m: { contextWindow: 1000000 } } })
        ).toEqual([{ type: 'turn.done', state: 'done', costUsd: 0.02 }]);
        expect(protocol.handle({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['out of tokens'] })).toEqual([
            { type: 'turn.done', state: 'error', costUsd: 0, error: 'out of tokens' }
        ]);
    });

    test('the turn ends on the uuid of its last main-chain assistant frame, which a subagent frame does not move', () => {
        const protocol = new ClaudeProtocol();
        protocol.handle({ type: 'assistant', uuid: 'u-1', message: { id: 'm1', content: [{ type: 'text', text: 'first' }] } });
        protocol.handle({ type: 'assistant', uuid: 'u-2', message: { id: 'm2', content: [{ type: 'text', text: 'last' }] } });
        protocol.handle({ type: 'assistant', uuid: 'u-sub', parent_tool_use_id: 'toolu_9', message: { id: 'm3', content: [{ type: 'text', text: 'sub' }] } });

        expect(protocol.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 })).toEqual([
            { type: 'text.final', ref: 'm2:t0' },
            { type: 'turn.done', state: 'done', costUsd: 0, native: { lastUuid: 'u-2' } }
        ]);
        expect(protocol.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 })).toEqual([
            { type: 'turn.done', state: 'done', costUsd: 0 }
        ]);
    });

    test('a result marks the reply the turn ended on as its final answer, never text a call came after or a failed turn', () => {
        const finals = (frames: unknown[], result: Record<string, unknown> = { subtype: 'success', is_error: false }): unknown[] => {
            const protocol = new ClaudeProtocol();

            for (const frame of frames) {
                protocol.handle(frame);
            }

            return protocol.handle({ type: 'result', total_cost_usd: 0, ...result }).filter((event) => event.type === 'text.final');
        };

        const narration = { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Reading it.' }] } };
        const call = { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }] } };
        const answer = { type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'Fixed.' }] } };

        expect(finals([narration, call, answer])).toEqual([{ type: 'text.final', ref: 'm3:t0' }]);
        expect(finals([narration, call])).toEqual([]);
        expect(finals([narration, call, answer], { subtype: 'error_during_execution', is_error: true })).toEqual([]);
    });

    test('the model the main chain answers with is held to the pick only as a plain model id', () => {
        const notesFor = (picked: string, answered: string): unknown[] => {
            const protocol = new ClaudeProtocol();
            protocol.expectModel(picked);

            return protocol
                .handle({ type: 'assistant', message: { id: 'msg_1', model: answered, content: [{ type: 'text', text: 'hi' }] } })
                .filter((event) => event.type === 'note');
        };

        expect(notesFor('claude-sonnet-5', 'claude-haiku-4-5')).toHaveLength(1);
        expect(notesFor('claude-haiku-4-5', 'claude-haiku-4-5-20251001')).toEqual([]);
        expect(notesFor('claude-opus-5-5[1m]', 'claude-opus-5-5')).toEqual([]);
        expect(notesFor('opus', 'claude-opus-5-5')).toEqual([]);
        expect(notesFor('us.anthropic.claude-opus-5-5-v1:0', 'claude-opus-5-5')).toEqual([]);
        expect(notesFor('claude-sonnet-5', '<synthetic>')).toEqual([]);
    });

    test('a refusal fallback of the main thread moves the pick it replaced, and one of a subagent changes nothing', () => {
        const fallback = (picked: string, frame: Record<string, unknown> = {}) => {
            const protocol = new ClaudeProtocol();
            protocol.expectModel(picked);

            const events = protocol.handle({
                type: 'system',
                subtype: 'model_refusal_fallback',
                trigger: 'refusal',
                direction: 'retry',
                scope: 'session',
                original_model: 'claude-opus-5-5',
                fallback_model: 'claude-opus-4-8',
                request_id: null,
                ...frame
            });

            const answer = protocol.handle({ type: 'assistant', message: { id: 'm1', model: 'claude-opus-4-8', content: [{ type: 'text', text: 'hi' }] } });

            return [...events, ...answer.filter((event) => event.type === 'note')];
        };

        const notice: BackendEvent = {
            type: 'note',
            level: 'warning',
            text: 'Claude Code switched this chat from claude-opus-5-5 to claude-opus-4-8 after a refusal.'
        };

        expect(fallback('claude-opus-5-5[1m]')).toEqual([{ type: 'model', model: 'claude-opus-4-8', replaces: 'claude-opus-5-5' }, notice]);
        expect(fallback('claude-opus-5-5', { scope: undefined })).toEqual([{ type: 'model', model: 'claude-opus-4-8', replaces: 'claude-opus-5-5' }, notice]);
        expect(fallback('claude-sonnet-5')).toEqual([
            { type: 'model', model: 'claude-opus-4-8' },
            notice,
            { type: 'note', level: 'warning', text: 'Claude Code runs claude-opus-4-8, not claude-sonnet-5 as picked.' }
        ]);
        expect(fallback('claude-opus-5-5', { scope: 'local' })).toEqual([
            { type: 'note', level: 'warning', text: 'Claude Code runs claude-opus-4-8, not claude-opus-5-5 as picked.' }
        ]);
    });

    test('a conversation reset empties the context and drops the goal of the conversation it discarded', () => {
        const protocol = new ClaudeProtocol(claudeGoalFromCommand('Goal set: ship it', null) ?? null);
        const reset = { type: 'conversation_reset', new_conversation_id: 'b', uuid: 'r1', session_id: 'a', trigger: 'clear' };

        expect(protocol.handle(reset)).toEqual([
            { type: 'usage', contextTokens: 0, cacheCleared: true },
            { type: 'goal', goal: null }
        ]);
        expect(protocol.handle(reset)).toEqual([{ type: 'usage', contextTokens: 0, cacheCleared: true }]);
    });

    test('a compaction boundary reports the size after the fold where the CLI names it, and leaves out what it does not', () => {
        const protocol = new ClaudeProtocol();
        const boundary = (meta?: unknown) =>
            protocol.handle({ type: 'system', subtype: 'compact_boundary', ...(meta === undefined ? {} : { compact_metadata: meta }) });

        expect(boundary({ trigger: 'manual', pre_tokens: 25513, post_tokens: 8603 })).toEqual([{ type: 'compaction', preTokens: 25513, postTokens: 8603 }]);
        expect(boundary({ trigger: 'manual', pre_tokens: 25513, post_tokens: 0 })).toEqual([{ type: 'compaction', preTokens: 25513 }]);
        expect(boundary()).toEqual([{ type: 'compaction', preTokens: null }]);
    });

    test("a compaction boundary under a subagent's call is not this chat's fold", () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'system',
                subtype: 'compact_boundary',
                parent_tool_use_id: 'toolu_1',
                compact_metadata: { pre_tokens: 9000, post_tokens: 3000 }
            })
        ).toEqual([]);
    });

    test('a live /compact on 2.1.319 reports both sizes and no count that would move the meter back', () => {
        const protocol = new ClaudeProtocol();
        const events = compact319.frames.flatMap((frame) => protocol.handle(frame));

        expect(events.filter((event) => event.type === 'compaction')).toEqual([{ type: 'compaction', preTokens: 25513, postTokens: 8603 }]);
        expect(events.filter((event) => event.type === 'usage' && event.contextTokens !== undefined && event.contextTokens > 0)).toEqual([]);
    });

    test('reads the next prompt Claude Code predicts, and nothing from an empty one', () => {
        const protocol = new ClaudeProtocol();

        expect(protocol.handle({ type: 'prompt_suggestion', suggestion: ' run the tests ', uuid: 'u-1', session_id: 's-1' })).toEqual([
            { type: 'prompt.suggestion', text: 'run the tests' }
        ]);
        expect(protocol.handle({ type: 'prompt_suggestion', suggestion: '  ', uuid: 'u-2', session_id: 's-1' })).toEqual([]);
    });

    test('an informational line is a warning note only under a tag that says something is not in effect', () => {
        const protocol = new ClaudeProtocol();

        const line = (frame: Record<string, unknown>) =>
            protocol.handle({ type: 'system', subtype: 'informational', level: 'warning', content: 'Managed hooks did not load', ...frame });

        for (const tag of ['hook_no_verdict', 'managed_mcp_arrived', 'managed_hooks_not_loaded', 'settings_not_in_effect']) {
            expect(line({ tag })).toEqual([{ type: 'note', level: 'warning', text: 'Managed hooks did not load' }]);
        }

        expect(line({ tag: 'some_later_tag' })).toEqual([]);
        expect(line({ tag: 'hook_no_verdict', content: '  ' })).toEqual([]);
    });

    test("a prompt a hook blocked is a warning note and ends its turn, and a Stop hook's notice says nothing", () => {
        const protocol = new ClaudeProtocol();
        const frames: ReadonlyArray<Record<string, unknown>> = informationalCapture.frames;
        const [blocked, answered] = frames.filter((frame) => frame.type === 'result').map((frame) => (frame.user_message_uuids as string[])[0]);
        const secondTurn = frames.findIndex((frame) => frame.isReplay === true);

        protocol.beginPrompt(blocked);
        expect(frames.slice(0, secondTurn).flatMap((frame) => protocol.handle(frame))).toEqual([
            { type: 'note', level: 'warning', text: 'A hook blocked this message: Blocked by the capture hook' },
            { type: 'turn.done', promptId: blocked, state: 'done', costUsd: 0 }
        ]);

        protocol.beginPrompt(answered);
        const events = frames.slice(secondTurn).flatMap((frame) => protocol.handle(frame));
        expect(events.filter((event) => event.type === 'note')).toEqual([]);
        expect(events.at(-1)).toMatchObject({ type: 'turn.done', promptId: answered, state: 'done' });
    });

    test('frames it does not know say nothing', () => {
        const protocol = new ClaudeProtocol();
        expect(protocol.handle({ type: 'rate_limit_event' })).toEqual([]);
        expect(protocol.handle('junk')).toEqual([]);
    });

    const STATUS: Record<string, number> = { rate_limit: 429, overloaded: 529, authentication_failed: 401, invalid_request: 400 };

    // The frames Claude Code 2.1.281 writes when the API turns a request away.
    const refused = (protocol: ClaudeProtocol, error: string, text: string): unknown[] => {
        protocol.handle({ type: 'assistant', uuid: 'u-1', message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text }] }, error });

        const status = STATUS[error];

        return protocol.handle({ type: 'result', subtype: 'success', is_error: true, api_error_status: status, result: text, total_cost_usd: 0 });
    };

    for (const window of ['5-hour', 'weekly', 'session', 'usage']) {
        test(`the first explicit ${window} refusal is a usage limit without a rate-limit event`, () => {
            const protocol = new ClaudeProtocol(null, () => 1_000_000);
            protocol.beginPrompt('first');
            const done = refused(protocol, 'rate_limit', `You've hit your ${window} limit · resets 8:30pm (Europe/Amsterdam)`)[0];

            expect(done).toMatchObject({ state: 'error', limit: { kind: 'usage' } });
            expect(done).not.toHaveProperty('limit.resetsAt');
        });
    }

    test('the note about a refused request names the limit and the subagent that made it', () => {
        const protocol = new ClaudeProtocol(null, () => 1_000_000);
        const text = "You've hit your 5-hour limit · resets 12pm (Europe/Amsterdam)";

        const noteOf = (error: string, said: string) =>
            protocol
                .handle({ type: 'assistant', parent_tool_use_id: 'toolu_a', message: { id: 'm1', content: [{ type: 'text', text: said }] }, error })
                .find((event) => event.type === 'note');

        expect(noteOf('rate_limit', text)).toMatchObject({ level: 'error', limit: { kind: 'usage' }, parentRef: 'toolu_a' });
        expect(noteOf('overloaded', 'Overloaded')).toMatchObject({ limit: { kind: 'overload' } });

        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } });
        expect(noteOf('invalid_request', 'Prompt is too long')).not.toHaveProperty('limit');
    });

    for (const error of ['authentication_failed', 'rate_limit', 'overloaded']) {
        test(`only an explicit main-chain authentication failure replaces the process: ${error}`, () => {
            const protocol = new ClaudeProtocol();
            const done = refused(protocol, error, 'Please /login again')[0];

            if (error === 'authentication_failed') {
                expect(done).toHaveProperty('replaceProcess', true);
            } else {
                expect(done).not.toHaveProperty('replaceProcess');
            }
        });
    }

    for (const error of ['authentication_failed', 'invalid_request']) {
        test(`a spent window of the plan makes no limit of another error: ${error}`, () => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 900 } });
            const done = refused(protocol, error, 'Refused for a reason of its own')[0];

            expect(done).toMatchObject({ state: 'error', error: 'Refused for a reason of its own' });
            expect(done).not.toHaveProperty('limit');
        });
    }

    test('a refusal only the result tells of is known by its status', () => {
        const resultOf = (status: number | null): unknown => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 900 } });

            return protocol.handle({ type: 'result', is_error: true, api_error_status: status, result: 'Refused' })[0];
        };

        expect(resultOf(429)).toMatchObject({ limit: { kind: 'usage', resetsAt: 900_000 } });
        expect(resultOf(400)).not.toHaveProperty('limit');
        expect(resultOf(null)).not.toHaveProperty('limit');
    });

    describe('an overloaded request before the one that failed', () => {
        const overloaded = {
            type: 'assistant',
            message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text: 'Overloaded' }] },
            error: 'overloaded'
        };

        test('is forgotten once the turn goes on', () => {
            const goneOn = [
                { type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'Reading on.' }] } },
                { type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } }
            ];

            for (const frame of goneOn) {
                const protocol = new ClaudeProtocol();
                protocol.handle(overloaded);
                protocol.handle(frame);

                expect(protocol.handle({ type: 'result', is_error: true, result: 'It broke' })[0]).not.toHaveProperty('limit');
            }
        });

        test('gives way to what the result says', () => {
            const protocol = new ClaudeProtocol();
            protocol.handle(overloaded);
            const done = protocol.handle({ type: 'result', is_error: true, api_error_status: 400, result: 'Prompt is too long' })[0];

            expect(done).toMatchObject({ state: 'error', error: 'Prompt is too long' });
            expect(done).not.toHaveProperty('limit');
        });

        test('is still the limit of a turn that only a sub-agent went on in', () => {
            const protocol = new ClaudeProtocol();
            protocol.handle(overloaded);
            protocol.handle({ type: 'assistant', parent_tool_use_id: 'child', message: { id: 'm2', content: [] } });

            expect(protocol.handle({ type: 'result', is_error: true, result: 'Overloaded' })[0]).toMatchObject({ limit: { kind: 'overload' } });
        });
    });

    test('a login the API turned away ends the turn as one to sign in for, and says so once', () => {
        const protocol = new ClaudeProtocol();
        const text = 'Failed to authenticate: OAuth session expired and could not be refreshed';
        const started = protocol.handle({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] }, error: 'authentication_failed' });
        expect(started.filter((event) => event.type === 'note' || event.type === 'text.done')).toEqual([]);
        expect(protocol.handle({ type: 'result', is_error: true, result: text })[0]).toMatchObject({ state: 'error', signIn: true, error: text });
    });

    for (const text of ['Invalid API key · Fix external API key', 'API Error: 401 {"error":{"type":"authentication_error","message":"invalid x-api-key"}}']) {
        test(`a refused API key is no login to renew: ${text}`, () => {
            const done = refused(new ClaudeProtocol(), 'authentication_failed', text)[0];
            expect(done).toMatchObject({ state: 'error', error: text, replaceProcess: true });
            expect(done).not.toHaveProperty('signIn');
        });
    }

    test('what the CLI said of a refused key counts, also when the errors of the result hold something else', () => {
        const protocol = new ClaudeProtocol();
        const text = 'Invalid API key · Fix external API key';
        protocol.handle({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text }] }, error: 'authentication_failed' });
        const done = protocol.handle({ type: 'result', is_error: true, errors: ['[ede_diagnostic] result_type=user'] })[0];
        expect(done).toMatchObject({ state: 'error', error: text, replaceProcess: true });
        expect(done).not.toHaveProperty('signIn');
    });

    test('child authentication errors and successful recovery do not replace the parent process', () => {
        const protocol = new ClaudeProtocol();
        protocol.handle({ type: 'assistant', parent_tool_use_id: 'child', error: 'authentication_failed', message: { content: [] } });
        expect(protocol.handle({ type: 'result', is_error: true })[0]).not.toHaveProperty('replaceProcess');
        protocol.handle({ type: 'assistant', error: 'authentication_failed', message: { content: [] } });
        expect(protocol.handle({ type: 'result', is_error: false })[0]).not.toHaveProperty('replaceProcess');
        expect(protocol.handle({ type: 'result', is_error: true })[0]).not.toHaveProperty('replaceProcess');
    });

    test('sparse rejections preserve a future reset within a turn and across usage failures', () => {
        const protocol = new ClaudeProtocol();
        const reset = Math.ceil(Date.now() / 1000) + 600;

        const rejection = (resetsAt?: number) =>
            protocol.handle({
                type: 'rate_limit_event',
                rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', ...(resetsAt === undefined ? {} : { resetsAt }) }
            });

        protocol.beginPrompt('first');
        rejection(reset);
        rejection();
        expect(refused(protocol, 'rate_limit', 'Usage limit')[0]).toHaveProperty('limit.resetsAt', reset * 1000);
        protocol.beginPrompt('second');
        rejection();
        expect(refused(protocol, 'rate_limit', 'Usage limit')[0]).toHaveProperty('limit.resetsAt', reset * 1000);
        protocol.beginPrompt('third');
        expect(refused(protocol, 'rate_limit', 'Bare 429')[0]).toHaveProperty('limit', { kind: 'overload' });
    });

    for (const recovery of ['success', 'other-error', 'overload', 'allowed', 'overage', 'invalid', 'expired', 'new-process'] as const) {
        test(`a cached reset cannot survive ${recovery}`, () => {
            let protocol = new ClaudeProtocol();
            const reset = Math.ceil(Date.now() / 1000) + 600;

            const rejection = (extra: Record<string, unknown> = {}) =>
                protocol.handle({
                    type: 'rate_limit_event',
                    rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', ...extra }
                });

            rejection({ resetsAt: reset });
            refused(protocol, 'rate_limit', 'Usage limit');
            protocol.beginPrompt('next');

            if (recovery === 'success' || recovery === 'other-error') {
                protocol.handle({ type: 'result', is_error: recovery === 'other-error' });
            } else if (recovery === 'overload') {
                refused(protocol, 'overloaded', 'Overloaded');
            } else if (recovery === 'allowed') {
                protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } });
            } else if (recovery === 'overage') {
                rejection({ isUsingOverage: true });
            } else if (recovery === 'invalid') {
                rejection({ resetsAt: -1 });
            } else if (recovery === 'new-process') {
                protocol = new ClaudeProtocol();
            }

            const clock = recovery === 'expired' ? jest.spyOn(Date, 'now').mockReturnValue(reset * 1000) : null;

            try {
                rejection();
                const done = refused(protocol, 'rate_limit', 'Usage limit')[0];
                expect(done).toHaveProperty('limit.kind', 'usage');
                expect(done).not.toHaveProperty('limit.resetsAt');
            } finally {
                clock?.mockRestore();
            }
        });
    }

    test('a reset that expires before the result cannot schedule another retry', () => {
        let now = 1000;
        const protocol = new ClaudeProtocol(null, () => now);
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 5 } });
        now = 5000;
        expect(refused(protocol, 'rate_limit', 'Usage limit')[0]).not.toHaveProperty('limit.resetsAt');
    });

    test('a cached reset in one window cannot hide an unknown current window', () => {
        const protocol = new ClaudeProtocol();

        protocol.handle({
            type: 'rate_limit_event',
            rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.ceil(Date.now() / 1000) + 600 }
        });

        refused(protocol, 'rate_limit', 'Usage limit');
        protocol.beginPrompt('next');
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } });
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' } });
        expect(refused(protocol, 'rate_limit', 'Usage limit')[0]).not.toHaveProperty('limit.resetsAt');
    });

    test('a different or unidentified sparse window cannot borrow a cached reset', () => {
        const protocol = new ClaudeProtocol();

        protocol.handle({
            type: 'rate_limit_event',
            rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.ceil(Date.now() / 1000) + 600 }
        });

        refused(protocol, 'rate_limit', 'Usage limit');
        protocol.beginPrompt('next');
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' } });
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } });
        expect(refused(protocol, 'rate_limit', 'Usage limit')[0]).not.toHaveProperty('limit.resetsAt');
    });

    test('a turn a spent window of the plan refused ends with a usage limit and its reset', () => {
        const protocol = new ClaudeProtocol(null, () => 0);

        protocol.handle({
            type: 'rate_limit_event',
            rate_limit_info: { status: 'rejected', resetsAt: 1_789_000_000, rateLimitType: 'five_hour', utilization: 1 }
        });

        expect(refused(protocol, 'rate_limit', "You've hit your session limit · resets 3pm")).toEqual([
            {
                type: 'turn.done',
                state: 'error',
                costUsd: 0,
                error: "You've hit your session limit · resets 3pm",
                native: { lastUuid: 'u-1' },
                limit: { kind: 'usage', resetsAt: 1_789_000_000_000 }
            }
        ]);
        // What the turn heard is its own: the next one fails for another reason and names no limit.
        expect(protocol.handle({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] })).toEqual([
            { type: 'turn.done', state: 'error', costUsd: 0, error: 'boom' }
        ]);
    });

    test('an overloaded model, or a 429 the plan did not explain, is an overload without a reset', () => {
        const protocol = new ClaudeProtocol(null, () => 0);
        expect(refused(protocol, 'overloaded', 'API Error: Repeated 529 Overloaded errors')).toMatchObject([{ state: 'error', limit: { kind: 'overload' } }]);
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_789_000_000, rateLimitType: 'five_hour' } });
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1_789_000_000, rateLimitType: 'five_hour' } });
        expect(refused(protocol, 'rate_limit', 'Request rejected (429)')).toMatchObject([{ state: 'error', limit: { kind: 'overload' } }]);
    });

    for (const reverse of [false, true]) {
        test(`all refused windows use the latest reset with reverse order ${reverse}`, () => {
            const protocol = new ClaudeProtocol(null, () => 0);

            const windows = [
                { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 900 },
                { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 500 }
            ];

            for (const window of reverse ? windows.toReversed() : windows) {
                protocol.handle({ type: 'rate_limit_event', rate_limit_info: window });
            }

            expect(refused(protocol, 'rate_limit', 'Usage limit')).toMatchObject([{ limit: { kind: 'usage', resetsAt: 900000 } }]);
        });
    }

    for (const resetsAt of [undefined, NaN, Infinity, -1, 0, 8.64e12]) {
        test(`an unknown or invalid window reset ${resetsAt} prevents a scheduled usage reset`, () => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt } });
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 500 } });
            const done = refused(protocol, 'rate_limit', 'Usage limit')[0];
            expect(done).toMatchObject({ limit: { kind: 'usage' } });
            expect(done).not.toHaveProperty('limit.resetsAt');
        });
    }

    for (const status of ['allowed', 'allowed_warning', 'future_status']) {
        test(`a different ${status} window does not remove a refusal`, () => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 900 } });
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: 500 } });
            expect(refused(protocol, 'rate_limit', 'Usage limit')).toMatchObject([{ limit: { kind: 'usage', resetsAt: 900000 } }]);
        });
    }

    test('allowing a blocked window retains another window with an unknown reset', () => {
        const protocol = new ClaudeProtocol(null, () => 0);
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' } });
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 500 } });
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } });
        const done = refused(protocol, 'rate_limit', 'Usage limit')[0];
        expect(done).toMatchObject({ limit: { kind: 'usage' } });
        expect(done).not.toHaveProperty('limit.resetsAt');
    });

    test("a new prompt does not inherit another prompt's refused windows", () => {
        const protocol = new ClaudeProtocol(null, () => 0);
        protocol.beginPrompt('first');
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 900 } });
        protocol.beginPrompt('second');
        expect(refused(protocol, 'rate_limit', 'Unexplained 429')).toMatchObject([{ limit: { kind: 'overload' } }]);
    });

    for (const overage of [{ overageStatus: 'allowed' }, { overageStatus: 'allowed_warning' }, { isUsingOverage: true }, { overageInUse: true }]) {
        test(`overage ${JSON.stringify(overage)} permits only its own window`, () => {
            const protocol = new ClaudeProtocol(null, () => 0);
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 900 } });
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 500 } });
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', ...overage } });
            expect(refused(protocol, 'rate_limit', 'Usage limit')).toMatchObject([{ limit: { kind: 'usage', resetsAt: 500000 } }]);
        });
    }

    test('a refused window on a turn that still answered is no limit', () => {
        const protocol = new ClaudeProtocol(null, () => 0);
        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_789_000_000, rateLimitType: 'five_hour' } });

        expect(protocol.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 })).toEqual([
            { type: 'turn.done', state: 'done', costUsd: 0 }
        ]);
    });

    test('what a turn says about the plan leaves the chat as a limits event', () => {
        const protocol = new ClaudeProtocol(null, () => 0);

        expect(
            protocol.handle({ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', utilization: 0.31, resetsAt: 1_789_000_000 } })
        ).toEqual([
            {
                type: 'limits',
                update: {
                    kind: 'claude',
                    windows: [{ id: 'five_hour', label: 'Session', kind: 'session', durationMs: 18_000_000, used: 0.31, resetsAt: 1_789_000_000_000 }]
                }
            }
        ]);
    });

    test('a command or a monitor in the background is started once and ended by whatever says so first', () => {
        const protocol = new ClaudeProtocol();

        const started = (taskId: string, extra: Record<string, unknown>) =>
            protocol.handle({ type: 'system', subtype: 'task_started', task_id: taskId, description: 'Watch the build', ...extra });

        expect(started('b1', { task_type: 'local_bash', tool_use_id: 'toolu_b1', is_backgrounded: true })).toEqual([
            { type: 'background.started', taskId: 'b1', ref: 'toolu_b1', monitor: false, description: 'Watch the build' },
            { type: 'tool.progress', ref: 'toolu_b1', startedAt: null, description: 'Watch the build' }
        ]);
        // A plugin's monitor has no call behind it, and an ambient one is the CLI's own business.
        expect(started('m1', { task_type: 'monitor_mcp' })).toEqual([
            { type: 'background.started', taskId: 'm1', ref: null, monitor: true, description: 'Watch the build' }
        ]);
        expect(started('m2', { task_type: 'monitor_ws', ambient: true })).toEqual([]);
        expect(protocol.handle({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'killed' } })).toEqual([
            { type: 'background.ended', taskId: 'b1' }
        ]);
        expect(protocol.handle({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'killed' })).toEqual([
            { type: 'task.done', ref: null, taskId: 'b1', summary: null, ok: false, usage: null, outputFile: null }
        ]);
        expect(protocol.handle({ type: 'system', subtype: 'task_notification', task_id: 'm1', status: 'completed' })[0]).toEqual({
            type: 'background.ended',
            taskId: 'm1'
        });
    });

    // The frames as the Agent SDK 0.3.354 types them; none of our recordings holds one yet.
    test('an MCP call the CLI moved to the background runs there until its task ends', () => {
        const protocol = new ClaudeProtocol();
        const task = { type: 'system', task_id: 'mcp1', tool_use_id: 'toolu_mcp' };

        expect(protocol.handle({ ...task, subtype: 'task_started', task_type: 'mcp_task', description: 'build/run' })).toContainEqual({
            type: 'background.started',
            taskId: 'mcp1',
            ref: 'toolu_mcp',
            monitor: true,
            description: 'build/run'
        });
        expect(protocol.handle({ ...task, subtype: 'task_notification', status: 'completed', summary: 'Built' }).map((event) => event.type)).toEqual([
            'background.ended',
            'task.done'
        ]);
    });

    test('a foreground command the CLI moves to the background runs there until its task ends, and one that stays in the foreground never does', () => {
        const backgroundAfter = (frames: readonly unknown[]) => {
            const { thread, send } = projectedChat();

            return frames.map((frame) => {
                send(frame);

                return (thread.info.background ?? []).map((task) => task.id);
            });
        };

        const frames: ReadonlyArray<Record<string, unknown>> = autoBackgroundCapture.frames;
        const moved = backgroundAfter(frames);
        const toolResult = frames.findIndex((frame) => frame.tool_use_result !== undefined);
        const taskEnded = frames.findIndex((frame) => frame.subtype === 'task_updated');
        expect(moved[toolResult]).toEqual(['bxhe7wgon']);
        expect(moved[taskEnded - 1]).toEqual(['bxhe7wgon']);
        expect(moved[taskEnded]).toEqual([]);
        expect(moved.at(-1)).toEqual([]);
        expect(backgroundAfter(foregroundBashCapture.frames).every((ids) => ids.length === 0)).toBe(true);
    });

    // The launch text is what Claude Code 2.1.273 and 2.1.274 wrote to their transcripts; 2.1.282 still carries it and ends the task this way.
    test('a workflow ends on whichever says so first, its task status or its notification', () => {
        const launch = (protocol: ClaudeProtocol) =>
            protocol.handle({
                type: 'user',
                message: {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_wf',
                            content: 'Workflow launched in background. Task ID: wtbdiuq1l\nSummary: Review the PR\nRun ID: wf_230f9737-7f9'
                        }
                    ]
                }
            });

        const byStatus = new ClaudeProtocol();

        expect(launch(byStatus)).toEqual([
            { type: 'workflow.progress', ref: 'toolu_wf', workflow: { name: null, taskId: 'wtbdiuq1l', phases: [], agents: [] } },
            { type: 'tool.done', ref: 'toolu_wf', output: expect.stringMatching(/^Workflow launched in background/), state: 'done' }
        ]);
        expect(byStatus.handle({ type: 'system', subtype: 'task_updated', task_id: 'wtbdiuq1l', patch: { status: 'failed' } })).toEqual([
            { type: 'task.done', ref: 'toolu_wf', taskId: 'wtbdiuq1l', summary: null, ok: false }
        ]);
        expect(byStatus.handle({ type: 'system', subtype: 'task_updated', task_id: 'wtbdiuq1l', patch: { status: 'failed' } })).toEqual([]);

        const byNotification = new ClaudeProtocol();

        byNotification.handle({
            type: 'system',
            subtype: 'task_started',
            task_id: 'w2',
            tool_use_id: 'toolu_wf2',
            description: 'Review the PR',
            task_type: 'local_workflow',
            workflow_name: 'review'
        });

        const summary = 'Dynamic workflow "Review the PR" completed';

        expect(
            byNotification.handle({ type: 'system', subtype: 'task_notification', task_id: 'w2', tool_use_id: 'toolu_wf2', status: 'completed', summary })
        ).toEqual([{ type: 'task.done', ref: 'toolu_wf2', taskId: 'w2', summary, ok: true, usage: null, outputFile: null }]);
        expect(byNotification.handle({ type: 'system', subtype: 'task_updated', task_id: 'w2', patch: { status: 'completed' } })).toEqual([]);
    });

    // As Claude Code 2.1.282 streamed a two-phase workflow, trimmed to what is read.
    test("a workflow's progress is its phases and agents, whole, from the frames that carry it", () => {
        const protocol = new ClaudeProtocol();

        expect(
            protocol.handle({
                type: 'system',
                subtype: 'task_started',
                task_id: 'w4u5arky1',
                tool_use_id: 'toolu_wf',
                description: 'Write alpha to a.txt in phase 1, then read it in phase 2',
                task_type: 'local_workflow',
                workflow_name: 'write-and-read-workflow'
            })
        ).toEqual([
            { type: 'workflow.progress', ref: 'toolu_wf', workflow: { name: 'write-and-read-workflow', taskId: 'w4u5arky1', phases: [], agents: [] } },
            { type: 'tool.progress', ref: 'toolu_wf', startedAt: null, description: 'Write alpha to a.txt in phase 1, then read it in phase 2' }
        ]);

        const progress = (extra: Record<string, unknown>) =>
            protocol.handle({
                type: 'system',
                subtype: 'task_progress',
                task_id: 'w4u5arky1',
                tool_use_id: 'toolu_wf',
                description: 'Read: read-file',
                usage: { total_tokens: 32403, tool_uses: 2, duration_ms: 9188 },
                last_tool_name: 'read-file',
                ...extra
            });

        expect(progress({})).toEqual([{ type: 'tool.progress', ref: 'toolu_wf', startedAt: null, description: 'Read: read-file' }]);
        expect(
            progress({
                workflow_progress: [
                    { type: 'workflow_phase', index: 2, title: 'Read' },
                    { type: 'workflow_phase', index: 1, title: 'Write' },
                    { type: 'workflow_log', message: 'phase 2' },
                    {
                        type: 'workflow_agent',
                        index: 2,
                        label: 'read-file',
                        phaseIndex: 2,
                        phaseTitle: 'Read',
                        agentId: 'a39a837ca1c2b3767',
                        model: 'claude-haiku-4-5',
                        state: 'start',
                        startedAt: 1790321947950,
                        queuedAt: 1790321947949
                    },
                    {
                        type: 'workflow_agent',
                        index: 1,
                        label: 'write-file',
                        phaseIndex: 1,
                        phaseTitle: 'Write',
                        agentId: 'a8a14782f2a71dcab',
                        state: 'done',
                        startedAt: 1790321942528,
                        lastToolName: 'Write',
                        lastToolSummary: 'notes.md',
                        promptPreview: 'Write a note',
                        resultPreview: 'Wrote notes.md',
                        tokens: 16264,
                        toolCalls: 1,
                        durationMs: 5421
                    },
                    { type: 'workflow_agent', index: 3, label: 'check', phaseIndex: 2, state: 'error', error: 'blocked', queuedAt: 1790321947960 }
                ]
            })[0]
        ).toEqual({
            type: 'workflow.progress',
            ref: 'toolu_wf',
            workflow: {
                name: null,
                taskId: 'w4u5arky1',
                phases: [
                    { index: 1, title: 'Write' },
                    { index: 2, title: 'Read' }
                ],
                agents: [
                    {
                        index: 1,
                        label: 'write-file',
                        phaseIndex: 1,
                        agentId: 'a8a14782f2a71dcab',
                        status: 'done',
                        startedAt: 1790321942528,
                        durationMs: 5421,
                        lastTool: 'Write',
                        lastToolSummary: 'notes.md',
                        promptPreview: 'Write a note',
                        resultPreview: 'Wrote notes.md'
                    },
                    {
                        index: 2,
                        label: 'read-file',
                        phaseIndex: 2,
                        agentId: 'a39a837ca1c2b3767',
                        status: 'running',
                        startedAt: 1790321947950,
                        durationMs: null,
                        lastTool: null
                    },
                    {
                        index: 3,
                        label: 'check',
                        phaseIndex: 2,
                        agentId: null,
                        status: 'failed',
                        startedAt: null,
                        durationMs: null,
                        lastTool: null,
                        error: 'blocked'
                    }
                ]
            }
        });
    });
});

describe('a wakeup the CLI scheduled', () => {
    const frames: ReadonlyArray<Record<string, unknown>> = wakeupCapture.frames;
    const results = frames.flatMap((frame, index) => (frame.type === 'result' ? [index] : []));
    const scheduling = frames.slice(0, results[0]! + 1);
    const woken = frames.slice(results[0]! + 1, results[1]! + 1);
    const promptId = (frames[results[0]!]!.user_message_uuids as string[])[0]!;
    const scheduledFor = 1_795_426_260_000;
    const wakeup = scheduledWakeupId('toolu_015e1RpPacrwWDvNJnRsmZko', scheduledFor);

    const background = (events: readonly BackendEvent[]) =>
        events.flatMap((event) => (event.type === 'background.started' || event.type === 'background.ended' ? [[event.type, event.taskId]] : []));

    /* The person's turn of the capture, which schedules the wakeup a minute out. */
    const schedule = () => {
        const clock = { now: scheduledFor - 60_000 };
        const protocol = new ClaudeProtocol(null, () => clock.now);
        protocol.beginPrompt(promptId);

        return { protocol, clock, events: scheduling.flatMap((frame) => protocol.handle(frame)) };
    };

    /* The turn the CLI opened by itself, starting at `at`. */
    const wake = (at: number, turn = woken) => {
        const run = schedule();
        run.clock.now = at;

        return turn.flatMap((frame) => run.protocol.handle(frame));
    };

    test('is background work from its result until the turn it starts', () => {
        const run = schedule();
        expect(background(run.events)).toEqual([['background.started', wakeup]]);
        run.clock.now = scheduledFor;
        expect(background(run.protocol.handle(woken[0]))).toEqual([['background.ended', wakeup]]);
    });

    const notified = woken.map((frame) => (frame.type === 'result' ? { ...frame, origin: { kind: 'task-notification' } } : frame));

    /* What the woken turn's events leave in a thread of its own: whether each turn is marked as the wakeup. */
    const marks = (events: readonly BackendEvent[]) => {
        const thread = probeThread();
        const projector = new ThreadProjector(thread, { providerName: 'Claude' });

        for (const event of events) {
            projector.project(1, event);
        }

        return thread.list().flatMap((item) => (item.kind === 'turn' ? [item.wakeup] : []));
    };

    test('a turn the CLI starts up to two minutes early is the wakeup once its result is not a task notification', () => {
        const early = wake(scheduledFor - 30_000);

        expect(background(early)).toEqual([['background.ended', wakeup]]);
        expect(early.slice(-3).map((event) => event.type)).toEqual(['background.ended', 'turn.wakeup', 'turn.done']);
        expect(background(wake(scheduledFor - 121_000))).toEqual([]);
        expect(background(wake(scheduledFor - 30_000, notified))).toEqual([]);
    });

    test('marks the turn it starts, and one that came early once its result settles it', () => {
        expect(marks(wake(scheduledFor))).toEqual([true]);
        expect(marks(wake(scheduledFor - 30_000))).toEqual([true]);
    });

    test('leaves a turn a task notification or nothing it knows of started unmarked', () => {
        expect(marks(wake(scheduledFor - 30_000, notified))).toEqual([undefined]);
        expect(marks(wake(scheduledFor - 121_000))).toEqual([undefined]);
    });

    test("marks nothing for a person's prompt that took it along or a Stop that dropped it", () => {
        const late = schedule();
        late.clock.now = scheduledFor;
        late.protocol.beginPrompt('p2');
        const joined = woken.flatMap((frame) => late.protocol.handle(frame));

        const stopped = schedule();
        stopped.protocol.beginPrompt('p2');
        stopped.protocol.handle({ type: 'assistant', message: { id: 'm-stop', content: [{ type: 'text', text: 'working' }] } });
        stopped.protocol.noteInterrupt();
        const dropped = stopped.protocol.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ['p2'] });

        expect(background(joined)).toEqual([['background.ended', wakeup]]);
        expect(background(dropped)).toEqual([['background.ended', wakeup]]);
        expect([...joined, ...dropped].some((event) => event.type === 'turn.wakeup')).toBe(false);
    });

    test('a one-shot CronCreate job holds the process until the turn it fires, and a recurring one holds nothing but says so', () => {
        let now = 0;
        const protocol = new ClaudeProtocol(null, () => now);
        const held: Array<[string, string]> = [];
        const notes: string[] = [];
        const once = scheduledWakeupId('toolu_018UJrG6sfKqeMEyxoV1jwki', 1_795_426_380_000);

        for (const frame of frames) {
            // The capture's own times: each frame that has one moves the clock there.
            now = typeof frame.timestamp === 'string' ? Date.parse(frame.timestamp) : now;

            if (isPrompt(frame)) {
                protocol.beginPrompt(String(frame.uuid));
            }

            for (const event of protocol.handle(frame)) {
                if ((event.type === 'background.started' || event.type === 'background.ended') && event.taskId === once) {
                    held.push([event.type, new Date(now).toISOString()]);
                } else if (event.type === 'turn.wakeup') {
                    held.push([event.type, new Date(now).toISOString()]);
                } else if (event.type === 'note') {
                    notes.push(event.text);
                }
            }
        }

        // The ScheduleWakeup fired first; the recurring job's turn at 09:32:18 left the one-shot waiting, and its own turn ended it.
        expect(held).toEqual([
            ['turn.wakeup', '2026-11-23T09:31:01.785Z'],
            ['background.started', '2026-11-23T09:31:07.928Z'],
            ['background.ended', '2026-11-23T09:33:02.024Z'],
            ['turn.wakeup', '2026-11-23T09:33:02.024Z']
        ]);
        expect(notes.filter((text) => text.startsWith('Claude scheduled a recurring task'))).toHaveLength(1);
    });

    test('a one-shot job that fires while the wakeup waits marks its own turn and leaves the wakeup waiting', () => {
        const captured = frames.findIndex((frame) => JSON.stringify(frame).includes('"CronCreate"'));

        for (const wait of [30_000, 3_600_000]) {
            let now = Date.parse('2026-11-23T09:31:07.928Z');
            const protocol = new ClaudeProtocol(null, () => now);
            // The turn of the capture that makes the one-shot job, due at 09:33.
            const made = frames.slice(captured, results.find((index) => index > captured)! + 1).flatMap((frame) => protocol.handle(frame));
            const job = background(made).at(-1)![1];

            const due = 1_795_426_380_000;
            protocol.handle({ type: 'assistant', message: { id: 'm-2', content: [{ type: 'tool_use', id: 'toolu_2', name: 'ScheduleWakeup', input: {} }] } });

            protocol.handle({
                type: 'user',
                message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: '' }] },
                tool_use_result: { scheduledFor: due + wait, clampedDelaySeconds: 60, wasClamped: false }
            });

            protocol.handle({ type: 'result', subtype: 'success' });
            now = due + 2_000;
            const fired = woken.flatMap((frame) => protocol.handle(frame));

            expect(background(fired)).toEqual([['background.ended', job]]);
            expect(fired.filter((event) => event.type === 'turn.wakeup')).toHaveLength(1);
        }
    });

    const calls = [
        ['a new call replaces it', { scheduledFor: scheduledFor + 60_000, clampedDelaySeconds: 120, wasClamped: false }, false],
        ['stop: true reports no time and ends it', { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false }, false],
        ['a failed call ends it', 'Error: the wakeup could not be scheduled', true]
    ] as const;

    for (const [name, result, isError] of calls) {
        test(name, () => {
            const { protocol } = schedule();
            protocol.beginPrompt('p2');

            const events = [
                { type: 'assistant', message: { id: 'm-next', content: [{ type: 'tool_use', id: 'toolu_next', name: 'ScheduleWakeup', input: {} }] } },
                {
                    type: 'user',
                    message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_next', content: '', is_error: isError }] },
                    tool_use_result: result
                }
            ].flatMap((frame) => protocol.handle(frame));

            const replaced =
                typeof result === 'string' || result.scheduledFor === 0 ? [] : [['background.started', scheduledWakeupId('toolu_next', result.scheduledFor)]];

            expect(background(events)).toEqual([['background.ended', wakeup], ...replaced]);
        });
    }
});

describe('goals', () => {
    const objective = 'the assistant has written the word banana in two separate turns (the first reply alone is not enough)';

    test('a goal run of Claude Code 2.1.296 is set, checked once and met within the one turn it runs in', () => {
        const protocol = new ClaudeProtocol();
        protocol.beginPrompt('33333333-3333-4333-8333-333333333333');
        const events = goalCapture.frames.flatMap((frame) => protocol.handle(frame));
        const goals = events.filter((event) => event.type === 'goal');

        expect(goals.map((event) => event.goal)).toEqual([
            { objective, status: 'active', checks: 0 },
            expect.objectContaining({ objective, status: 'active', checks: 1 }),
            expect.objectContaining({ objective, status: 'complete', checks: 1 })
        ]);
        expect(goals[1]?.goal?.lastCheck).toStartWith("Only one assistant turn containing 'banana'");
        expect(events.some((event) => event.type === 'note' && event.text.startsWith('Goal not met yet: Only one assistant turn'))).toBe(true);
        // The goal is complete before the turn ends, so whatever settles on that end reads it so.
        const types = events.map((event) => event.type);
        expect(types.lastIndexOf('goal')).toBeLessThan(types.indexOf('turn.done'));
        expect(events.filter((event) => event.type === 'turn.done')).toHaveLength(1);
    });

    test('a stopped goal turn leaves the goal set, and the next answer takes it up again', () => {
        const protocol = new ClaudeProtocol({ objective: 'tests pass', status: 'active', checks: 2 });
        protocol.beginPrompt('prompt');
        protocol.handle({ type: 'assistant', message: { id: 'm1', model: 'claude', content: [{ type: 'text', text: 'working' }] } });
        protocol.noteInterrupt();
        const stopped = protocol.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ['prompt'] });
        expect(stopped.find((event) => event.type === 'goal')).toEqual({ type: 'goal', goal: { objective: 'tests pass', status: 'paused', checks: 2 } });

        protocol.beginPrompt('next');
        const again = protocol.handle({ type: 'assistant', message: { id: 'm2', model: 'claude', content: [{ type: 'text', text: 'on it' }] } });
        expect(again.find((event) => event.type === 'goal')).toEqual({ type: 'goal', goal: { objective: 'tests pass', status: 'active', checks: 2 } });
    });

    test('a goal the CLI cleared after an unrecoverable error ends, says why and is not taken up by the next answer', () => {
        const protocol = new ClaudeProtocol({ objective: 'x', status: 'active', checks: 1 });
        protocol.beginPrompt('prompt');
        // The line Claude Code 2.1.323 writes, as quoted from a recording; none of ours holds it yet.
        const content = 'Goal cleared after an unrecoverable error (context limit reached): "x". Run /goal again to continue.';
        const cleared = protocol.handle({ type: 'system', subtype: 'informational', level: 'warning', content });
        expect(cleared).toEqual([
            { type: 'goal', goal: null },
            { type: 'note', level: 'warning', text: content }
        ]);

        const ended = protocol.handle({ type: 'result', subtype: 'error_during_execution', is_error: true, user_message_uuids: ['prompt'] });
        expect(ended.some((event) => event.type === 'goal')).toBe(false);
        protocol.beginPrompt('next');
        const answered = protocol.handle({ type: 'assistant', message: { id: 'm2', model: 'claude', content: [{ type: 'text', text: 'on it' }] } });
        expect(answered.some((event) => event.type === 'goal')).toBe(false);
    });

    test('a turn that ends while a background agent still runs leaves the goal active, since the check waits for it', () => {
        const protocol = new ClaudeProtocol({ objective: 'docs written', status: 'active', checks: 0 });
        protocol.beginPrompt('prompt');

        protocol.handle({
            type: 'system',
            subtype: 'task_started',
            task_id: 'agent-1',
            tool_use_id: 'toolu_1',
            task_type: 'local_agent',
            is_backgrounded: true
        });

        protocol.handle({ type: 'assistant', message: { id: 'm1', model: 'claude', content: [{ type: 'text', text: 'started a helper' }] } });
        const ended = protocol.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ['prompt'] });
        expect(ended.some((event) => event.type === 'goal')).toBe(false);
    });

    test('an MCP call in the background does not keep a goal open, since the check does not wait for it', () => {
        const protocol = new ClaudeProtocol({ objective: 'docs written', status: 'active', checks: 0 });
        protocol.beginPrompt('prompt');
        protocol.handle({ type: 'system', subtype: 'task_started', task_id: 'mcp1', tool_use_id: 'toolu_1', task_type: 'mcp_task', description: 'build/run' });
        protocol.handle({ type: 'assistant', message: { id: 'm1', model: 'claude', content: [{ type: 'text', text: 'done' }] } });
        const ended = protocol.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ['prompt'] });
        expect(ended.find((event) => event.type === 'goal')).toMatchObject({ goal: { status: 'complete' } });
    });

    for (const [name, sentBack] of [
        ['its own check', true],
        ['another hook', false]
    ] as const) {
        test(`a goal is paused, not met, when Claude Code ends a turn ${name} sent back too often`, () => {
            const protocol = new ClaudeProtocol({ objective: 'tests pass', status: 'active', checks: 8 });
            protocol.beginPrompt('prompt');
            protocol.handle({ type: 'assistant', message: { id: 'm1', model: 'claude', content: [{ type: 'text', text: 'one more try' }] } });

            if (sentBack) {
                protocol.handle({ type: 'user', isSynthetic: true, message: { content: 'Stop hook feedback:\n[tests pass]: two still fail' } });
            }

            // The start of the line Claude Code 2.1.336 and 2.1.354 hold; none of our recordings holds it yet.
            const content = 'A hook blocked the turn from ending 9 consecutive times';
            const events = protocol.handle({ type: 'system', subtype: 'informational', level: 'warning', content });
            expect(events).toEqual([
                { type: 'goal', goal: expect.objectContaining({ objective: 'tests pass', status: 'paused', checks: sentBack ? 9 : 8 }) },
                { type: 'note', level: 'warning', text: expect.stringContaining('stopped working toward the goal') }
            ]);

            const ended = protocol.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuids: ['prompt'] });
            expect(ended.some((event) => event.type === 'goal')).toBe(false);
            expect(protocol.goalActive).toBe(false);
        });
    }

    test('the command answers of Claude Code read as the goal they leave', () => {
        expect(claudeGoalFromCommand('Goal set: ship it', null)).toEqual({ objective: 'ship it', status: 'active', checks: 0 });
        expect(claudeGoalFromCommand('Goal cleared: ship it', null)).toBeNull();
        expect(claudeGoalFromCommand('No goal set. Usage: `/goal <condition>`', null)).toBeNull();
        expect(claudeGoalFromCommand('Goal active: ship it (3 turns)\nLast check: the build fails', null)).toEqual({
            objective: 'ship it',
            status: 'active',
            checks: 3,
            lastCheck: 'the build fails'
        });
        expect(claudeGoalFromCommand('Goal active: ship it (not yet evaluated)', null)).toEqual({ objective: 'ship it', status: 'active', checks: 0 });
        expect(claudeGoalFromCommand('Compacted the conversation', null)).toBeUndefined();
        expect(claudeGoalCheck('Stop hook feedback:\n[other]: nope', { objective: 'ship it', status: 'active' })).toBeUndefined();
    });
});

describe('an advisor call', () => {
    test("is server-side work inside the main agent's message: no tool row, the context of the main model alone, and its cost in the turn's", () => {
        const protocol = new ClaudeProtocol();
        protocol.beginPrompt('p-first');
        const events = advisorCapture.frames.flatMap((frame) => protocol.handle(frame));
        const blocks = advisorCapture.frames.flatMap((frame) => ((frame.message?.content ?? []) as Array<{ type: string }>).map((block) => block.type));

        expect(blocks).toContain('server_tool_use');
        expect(blocks).toContain('advisor_tool_result');
        expect(events.filter((event) => event.type.startsWith('tool.') || event.type.startsWith('task.'))).toEqual([]);
        expect(events.filter((event) => event.type === 'text.done').map((event) => event.type === 'text.done' && event.text)).toEqual([
            'De advisor bevestigde dat 97 een priemgetal is, omdat 2, 3, 5 en 7 het getal niet delen.'
        ]);
        // The advisor read 43594 tokens of its own; the context is what the main model's request held.
        expect(new Set(events.flatMap((event) => (event.type === 'usage' && event.contextTokens !== undefined ? [event.contextTokens] : [])))).toEqual(
            new Set([42013])
        );
        expect(events.at(-1)).toMatchObject({ type: 'turn.done', promptId: 'p-first', state: 'done', costUsd: 0.3047579 });
    });
});

/* A chat of one protocol, and a `send` that projects what a frame of it says into the thread. */
function projectedChat() {
    const protocol = new ClaudeProtocol();
    const thread = probeThread();
    const projector = new ThreadProjector(thread, { providerName: 'Claude' });

    const send = (frame: unknown, generation = 1): void => {
        for (const event of protocol.handle(frame)) {
            projector.project(generation, event);
        }
    };

    return { thread, send };
}

/* A frame of the person's own prompt, which a capture of a whole session carries as a user frame with text. */
function isPrompt(frame: Record<string, unknown>): boolean {
    const content = (frame.message as { content?: unknown } | undefined)?.content;

    return (
        frame.type === 'user' &&
        (typeof content === 'string' || (Array.isArray(content) && content.some((block) => (block as { type?: string }).type === 'text')))
    );
}
