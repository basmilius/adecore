/*
 * What the projector spends on a usage event and a task frame in a long chat, and what the ACP protocol spends
 * on an update of a tool call that carries a large diff. It prints a report to compare by hand and holds no
 * threshold, so it is a script and none of the `*.perf.test.ts` gates:
 *   bun --conditions=source packages/agents/scripts/measure-chat-projector.ts --runs=5
 */
import type { ChatInfo, ChatItem } from '@adecore/agent-contracts';
import { AcpProtocol, acpStopWords } from '../src/backends/acp-protocol.ts';
import { estimateContextBreakdown } from '../src/chat/context-breakdown.ts';
import { ThreadProjector } from '../src/chat/projector.ts';
import { ChatThread } from '../src/chat/thread.ts';

const SIZES = [3_000, 10_000];
const USAGE_EVENTS = 200;
const TOOL_UPDATES = 50;
const DIFF_BYTES = 1024 * 1024;

const info: ChatInfo = {
    chatId: 'bench',
    provider: 'claude',
    cwd: '/',
    agentSessionId: null,
    model: null,
    selection: { model: 'bench', options: {} },
    runtimeMode: 'full-access',
    status: 'running',
    running: true,
    activeTurnId: 'turn-1',
    slashCommands: [],
    usage: { contextTokens: 0, contextWindow: null, costUsd: 0, turns: 0 },
    createdAt: 0
};

function parseRuns(argv: readonly string[]): number {
    const flag = argv.find((arg) => arg.startsWith('--runs='));
    const parsed = Number.parseInt(flag?.slice('--runs='.length) ?? '', 10);

    return parsed > 0 ? parsed : 5;
}

/* A thread of a working chat: prompts, replies, tool calls with some output, and now and then a subagent. */
function chatItems(count: number): ChatItem[] {
    const items: ChatItem[] = [{ id: 'turn-1', kind: 'turn', createdAt: 0, turnId: 'turn-1', state: 'running', origin: 'user', endedAt: null, costUsd: 0 }];
    const output = 'line of tool output\n'.repeat(100);
    const reply = 'A sentence of the reply. '.repeat(20);

    for (let i = 1; i < count; i++) {
        const id = `item-${i}`;

        switch (i % 10) {
            case 0:
                items.push({ id, kind: 'user', createdAt: i, turnId: 'turn-1', text: reply } as ChatItem);

                break;
            case 1:
            case 2:
                items.push({ id, kind: 'assistant', createdAt: i, turnId: 'turn-1', text: reply } as ChatItem);

                break;
            case 9:
                items.push({
                    id,
                    kind: 'subagent',
                    createdAt: i,
                    turnId: 'turn-1',
                    toolUseId: `call-${i}`,
                    prompt: reply,
                    result: reply,
                    native: { agentId: `agent-${i}` }
                } as unknown as ChatItem);

                break;
            default:
                items.push({
                    id,
                    kind: 'tool',
                    createdAt: i,
                    turnId: 'turn-1',
                    name: i % 3 === 0 ? 'Read' : 'Bash',
                    input: { command: 'ls -la', description: 'List' },
                    output,
                    state: 'done',
                    parentToolUseId: null
                } as unknown as ChatItem);
        }
    }

    return items;
}

function time(work: () => void): number {
    const start = performance.now();
    work();

    return performance.now() - start;
}

function median(values: number[]): number {
    const sorted = [...values].sort((left, right) => left - right);

    return sorted[Math.floor(sorted.length / 2)]!;
}

function format(ms: number): string {
    return `${ms.toFixed(3)} ms`;
}

function measureProjector(size: number, runs: number): void {
    const items = chatItems(size);
    const list: number[] = [];
    const estimate: number[] = [];
    const usage: number[] = [];
    const task: number[] = [];

    for (let run = 0; run < runs; run++) {
        const thread = new ChatThread(info, items);
        const projector = new ThreadProjector(thread, { providerName: 'Bench', now: () => 1 });

        list.push(time(() => thread.list()));
        estimate.push(time(() => estimateContextBreakdown(thread.list(), 100_000)));

        // Each event a new count, so every one rebuilds the breakdown, as each assistant message does.
        usage.push(
            time(() => {
                for (let i = 1; i <= USAGE_EVENTS; i++) {
                    projector.project(1, { type: 'usage', contextTokens: 100_000 + i });
                }
            }) / USAGE_EVENTS
        );

        // A frame that names an agent no row has, so the search reads the whole thread.
        task.push(
            time(() => {
                for (let i = 0; i < USAGE_EVENTS; i++) {
                    projector.project(1, { type: 'task.done', ref: null, taskId: 'unknown-agent', summary: null, ok: true });
                }
            }) / USAGE_EVENTS
        );
    }

    console.log(`${size} items`);
    console.log(`  thread.list()                 ${format(median(list))}`);
    console.log(`  estimateContextBreakdown      ${format(median(estimate))}`);
    console.log(`  usage event, new count        ${format(median(usage))} per event`);
    console.log(`  task.done by unknown taskId   ${format(median(task))} per event`);
}

function bigText(seed: string): string {
    const line = `${seed} const value = compute(input, options); // padding padding padding\n`;

    return line.repeat(Math.ceil(DIFF_BYTES / line.length)).slice(0, DIFF_BYTES);
}

function measureToolUpdates(label: string, content: unknown[], resend: boolean, runs: number): void {
    const perUpdate: number[] = [];

    for (let run = 0; run < runs; run++) {
        const protocol = new AcpProtocol(1, {}, acpStopWords('Bench'));
        const call = { toolCallId: 'call-1', title: 'Change', kind: 'edit' };
        protocol.update('s', { sessionId: 's', update: { sessionUpdate: 'tool_call', ...call, status: 'pending', content } });

        perUpdate.push(
            time(() => {
                for (let i = 0; i < TOOL_UPDATES; i++) {
                    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'in_progress', rawInput: { step: i } };
                    protocol.update('s', { sessionId: 's', update: resend ? { ...update, content } : update });
                }
            }) / TOOL_UPDATES
        );
    }

    console.log(`  ${label.padEnd(44)} ${format(median(perUpdate))} per update`);
}

const runs = parseRuns(process.argv.slice(2));
console.log(`Bun ${Bun.version}, ${runs} runs, medians\n`);

for (const size of SIZES) {
    measureProjector(size, runs);
}

const oldText = bigText('old');
const newText = bigText('new');
const edit = [{ type: 'diff', path: '/repo/a.ts', oldText, newText }];
const multi = [edit[0], { type: 'diff', path: '/repo/b.ts', oldText: 'a\n', newText: 'b\n' }];
const patch = [
    {
        type: 'diff',
        changes: [{ operation: 'update', path: 'a.ts' }],
        patch: { format: 'git_patch', text: `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n${newText}` }
    }
];

console.log(`\nTool call with a 1 MB diff, ${TOOL_UPDATES} updates`);
measureToolUpdates('Edit, update without content', edit, false, runs);
measureToolUpdates('Edit, update resends content', edit, true, runs);
measureToolUpdates('two files (unified diff), without content', multi, false, runs);
measureToolUpdates('git_patch, update resends content', patch, true, runs);
