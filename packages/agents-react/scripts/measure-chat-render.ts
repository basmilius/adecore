/*
 * Deterministic chat rendering performance benchmark for `@adecore/agents-react`.
 * Measures React `<Profiler>` commit counts and durations, fiber-level row re-renders,
 * DOM element counts, and pure JS hot-function CPU time across five heavy workloads.
 *
 * Run from the repository root:
 *   bun --conditions=source packages/agents-react/scripts/measure-chat-render.ts
 * Optional flags:
 *   --runs=5 --warmup=1
 */
import type { ChatCheckpointDiff, ProviderCapabilities, ProviderInfo } from '@adecore/agent-contracts';
import type { EditorEngine } from '@adecore/editor';
import type { EditorView } from '@codemirror/view';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import i18next from 'i18next';
import type { ReactNode } from 'react';
import { initReactI18next } from 'react-i18next';
import remarkGfm from 'remark-gfm';
import type { Highlighter } from 'shiki';
import { compileReactSource } from '../../../scripts/react-compiler.ts';
import uiLocale from '../../ui/src/locales/en.ts';
import type { ChatThreadEvent, ChatThreadInfo, ChatThreadItem } from '../src/chat-sink.ts';
import type { ChatHost } from '../src/host/host.ts';
import { AGENTS_LOCALES } from '../src/locales.ts';
import type { ChatScope } from '../src/scope.ts';

const GLOBAL_KEY = '__adecoreChatBenchBootstrapped__';
const VIEWPORT = { width: 800, height: 600 };
const CHAT_ID = 'bench-chat';
const SCOPE_ID = 'bench-scope';
const CHAT_KEY = `${SCOPE_ID}/${CHAT_ID}`;
const SHIKI_THEME = 'github-light';
const SHIKI_LANGS = ['typescript', 'tsx', 'javascript', 'json', 'bash', 'css', 'html', 'text'] as const;

interface CliConfig {
    runs: number;
    warmup: number;
}

function parseArgs(argv: readonly string[]): CliConfig {
    let runs = 5;
    let warmup = 1;

    for (const arg of argv) {
        if (arg.startsWith('--runs=')) {
            const parsed = Number.parseInt(arg.slice('--runs='.length), 10);

            if (Number.isFinite(parsed) && parsed > 0) {
                runs = parsed;
            }
        } else if (arg.startsWith('--warmup=')) {
            const parsed = Number.parseInt(arg.slice('--warmup='.length), 10);

            if (Number.isFinite(parsed) && parsed >= 0) {
                warmup = parsed;
            }
        }
    }

    return { runs, warmup };
}

async function bootstrapEnvironment(): Promise<void> {
    const globals = globalThis as Record<string, unknown>;
    const nativeResponse = globalThis.Response;
    const nativeBlob = globalThis.Blob;
    const nativeDecompressionStream = globalThis.DecompressionStream;

    if (typeof document === 'undefined') {
        GlobalRegistrator.register({ url: 'http://localhost/', width: 1200, height: 800 });
        // Restore Bun web streams and Response.bytes needed by Shiki's inlined WASM loader.
        globalThis.Response = nativeResponse;
        globalThis.Blob = nativeBlob;
        globalThis.DecompressionStream = nativeDecompressionStream;
    } else if (typeof Response !== 'undefined' && typeof (Response.prototype as { bytes?: unknown }).bytes !== 'function') {
        Object.defineProperty(Response.prototype, 'bytes', {
            value: async function (this: Response) {
                return new Uint8Array(await this.arrayBuffer());
            },
            configurable: true
        });
    }

    globals.IS_REACT_ACT_ENVIRONMENT = true;

    if (!globals[GLOBAL_KEY]) {
        globals[GLOBAL_KEY] = true;

        // Match `scripts/test-preload.ts` so source imports run through the React Compiler as `dist` ships.
        Bun.plugin({
            name: 'bench-vite-worker',
            setup(build) {
                build.onResolve({ filter: /\?worker$/ }, (args) => ({ path: args.path, namespace: 'bench-vite-worker' }));
                build.onLoad({ filter: /.*/, namespace: 'bench-vite-worker' }, () => ({ contents: 'export default class {}', loader: 'js' }));
            }
        });

        Bun.plugin({
            name: 'bench-react-compiler',
            setup(build) {
                build.onLoad(
                    { filter: /[\\/]packages[\\/](ui|agents-react|editor-react|terminal|charts)[\\/]src[\\/](?!.*\.test\.tsx?$).*\.tsx?$/ },
                    async (args) => ({
                        contents: await compileReactSource(await Bun.file(args.path).text(), args.path),
                        loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts'
                    })
                );
            }
        });
    }

    if (!i18next.isInitialized) {
        const resources: Record<string, object> = { ui: uiLocale, ...(await AGENTS_LOCALES.en!()) };

        await i18next.use(initReactI18next).init({
            lng: 'en',
            fallbackLng: 'en',
            defaultNS: 'ui',
            initAsync: false,
            interpolation: { escapeValue: false },
            resources: { en: resources }
        });
    }
}

await bootstrapEnvironment();

// Dynamic imports run after the React Compiler plugin and DOM globals are active.
const React = await import('react');
const { act, createElement, Profiler } = React;
const { createRoot } = await import('react-dom/client');
const { createSmartEditorEngine } = await import('@adecore/editor');
const { diffDocument, parsePatch } = await import('@adecore/merge');
const { EditorView: CodeMirrorView } = await import('@codemirror/view');
const { createHighlighter } = await import('shiki/bundle/web');
const { ChatHostProvider } = await import('../src/host/host.ts');
const { ChatScopeContext } = await import('../src/scope.ts');
const { applyEvent, useChats } = await import('../src/state/chats.ts');
const { useProvidersStore } = await import('../src/state/providers.ts');
const { EMPTY_DRAFT, writeDraft } = await import('../src/chat/drafts.ts');
const { createRowKeeper, deriveTimelineRows, keepUnchangedRows } = await import('../src/chat/logic/timeline.ts');
const { Composer } = await import('../src/chat/ui/Composer.tsx');
const { codeHighlighter } = await import('../src/chat/ui/highlighter.ts');
const { ReplyMarkdown } = await import('../src/chat/ui/Markdown.tsx');
const { createMarkdownBlockSplitter, splitMarkdownBlocks } = await import('../src/chat/ui/markdown-blocks.ts');
const { forgetParsedMarkdown, parseMarkdown } = await import('../src/chat/ui/markdown-cache.ts');
const { rehypeFadeWords } = await import('../src/chat/ui/rehype-fade.ts');
const { Timeline } = await import('../src/chat/ui/Timeline.tsx');
const { default: UnifiedDiff } = await import('../src/chat/ui/UnifiedDiff.tsx');
// Preload the lazy diff renderer once so measured runs never time dynamic module loading.
await import('../src/chat/ui/diff/EditorPatchDiff.tsx');

interface Fiber {
    type: unknown;
    stateNode: unknown;
    memoizedProps: Record<string, unknown> | null;
    memoizedState: unknown;
    alternate: Fiber | null;
    child: Fiber | null;
    sibling: Fiber | null;
    return: Fiber | null;
}

interface ProfilerSample {
    commits: number;
    actualDurationMs: number;
    baseDurationMs: number;
}

class ManualResizeObserver {
    static readonly all = new Set<ManualResizeObserver>();
    readonly targets = new Set<Element>();
    readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        ManualResizeObserver.all.add(this);
    }

    observe(target: Element): void {
        this.targets.add(target);
    }

    unobserve(target: Element): void {
        this.targets.delete(target);
    }

    disconnect(): void {
        this.targets.clear();
        ManualResizeObserver.all.delete(this);
    }

    static resized(target: Element, width: number, height: number): void {
        const entry = { target, borderBoxSize: [{ inlineSize: width, blockSize: height }] } as unknown as ResizeObserverEntry;

        for (const observer of ManualResizeObserver.all) {
            if (observer.targets.has(target)) {
                observer.callback([entry], observer as unknown as ResizeObserver);
            }
        }
    }
}

class ManualClock {
    private nextId = 1;
    private nowMs = 1000;
    private queue = new Map<number, FrameRequestCallback>();

    readonly requestAnimationFrame = (callback: FrameRequestCallback): number => {
        const id = this.nextId++;
        this.queue.set(id, callback);

        return id;
    };

    readonly cancelAnimationFrame = (id: number): void => {
        this.queue.delete(id);
    };

    step(deltaMs: number): number {
        this.nowMs += deltaMs;
        const callbacks = [...this.queue.values()];
        this.queue.clear();

        for (const callback of callbacks) {
            callback(this.nowMs);
        }

        return callbacks.length;
    }

    pendingCount(): number {
        return this.queue.size;
    }

    clear(): void {
        this.queue.clear();
    }
}

interface LayoutModel {
    rowHeightAt(index: number): number;
    totalRowHeight(): number;
    composerHeight: number;
}

function installLayoutShims(layout: LayoutModel, clock: ManualClock): () => void {
    const names = ['ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
    const prevGlobals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    const prevWindow = names.map((name) => Object.getOwnPropertyDescriptor(window, name));
    const prevDocSelection = Object.getOwnPropertyDescriptor(document, 'getSelection');
    const prevWinSelection = Object.getOwnPropertyDescriptor(window, 'getSelection');
    const prevDocHasFocus = Object.getOwnPropertyDescriptor(document, 'hasFocus');
    const htmlProto = HTMLElement.prototype;
    const elProto = Element.prototype;
    const propNames = ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth', 'scrollHeight', 'scrollTop'] as const;
    const prevHtmlProps = propNames.map((name) => Object.getOwnPropertyDescriptor(htmlProto, name));
    const prevRect = Object.getOwnPropertyDescriptor(elProto, 'getBoundingClientRect');
    const scrollOffsets = new WeakMap<HTMLElement, number>();
    const pendingScrollEvents = new WeakSet<HTMLElement>();

    // Non-reentrant selection stub so CodeMirror's DOM sync never fires happy-dom's synchronous selectionchange back into EditorView.update.
    const selection = {
        rangeCount: 0,
        anchorNode: null,
        anchorOffset: 0,
        focusNode: null,
        focusOffset: 0,
        isCollapsed: true,
        removeAllRanges() {},
        addRange() {},
        collapse() {},
        extend() {},
        setBaseAndExtent() {}
    };

    Object.defineProperty(document, 'getSelection', { value: () => selection, configurable: true });
    Object.defineProperty(window, 'getSelection', { value: () => selection, configurable: true });
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });

    const heightOf = (element: HTMLElement): number => {
        const indexAttr = element.getAttribute('data-index');

        if (indexAttr !== null) {
            return layout.rowHeightAt(Number(indexAttr));
        }

        if (element.firstElementChild?.hasAttribute('data-composer') || element.querySelector?.('.cm-editor') !== null) {
            return layout.composerHeight;
        }

        const isViewport = element.classList.contains('chat-scroll') || element.parentElement?.classList.contains('chat-column') === true;

        return isViewport ? VIEWPORT.height : 24;
    };

    Object.defineProperties(htmlProto, {
        offsetHeight: {
            get(this: HTMLElement) {
                return heightOf(this);
            },
            configurable: true
        },
        offsetWidth: { get: () => VIEWPORT.width, configurable: true },
        clientHeight: { get: () => VIEWPORT.height, configurable: true },
        clientWidth: { get: () => VIEWPORT.width, configurable: true },
        scrollHeight: {
            get(this: HTMLElement) {
                if (this.classList.contains('chat-scroll')) {
                    return layout.totalRowHeight() + layout.composerHeight;
                }

                return heightOf(this);
            },
            configurable: true
        },
        scrollTop: {
            get(this: HTMLElement) {
                return scrollOffsets.get(this) ?? 0;
            },
            set(this: HTMLElement, value: number) {
                const prev = scrollOffsets.get(this) ?? 0;
                const max = Math.max(0, this.scrollHeight - this.clientHeight);
                const next = Math.max(0, Math.min(value, max));
                scrollOffsets.set(this, next);

                // Notify the virtualizer when Timeline pins scrollTop to the bottom, matching browser scroll dispatch.
                if (next !== prev && !pendingScrollEvents.has(this)) {
                    pendingScrollEvents.add(this);
                    queueMicrotask(() => {
                        pendingScrollEvents.delete(this);
                        this.dispatchEvent(new Event('scroll'));
                    });
                }
            },
            configurable: true
        }
    });

    Object.defineProperty(elProto, 'getBoundingClientRect', {
        value(this: Element) {
            const height = this instanceof HTMLElement ? heightOf(this) : 20;

            return { x: 0, y: 0, top: 0, left: 0, right: VIEWPORT.width, bottom: height, width: VIEWPORT.width, height, toJSON: () => ({}) };
        },
        configurable: true
    });

    Object.defineProperty(globalThis, 'ResizeObserver', { value: ManualResizeObserver, configurable: true });
    Object.defineProperty(window, 'ResizeObserver', { value: ManualResizeObserver, configurable: true });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { value: clock.requestAnimationFrame, configurable: true });
    Object.defineProperty(window, 'requestAnimationFrame', { value: clock.requestAnimationFrame, configurable: true });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: clock.cancelAnimationFrame, configurable: true });
    Object.defineProperty(window, 'cancelAnimationFrame', { value: clock.cancelAnimationFrame, configurable: true });

    return () => {
        clock.clear();
        ManualResizeObserver.all.clear();

        propNames.forEach((name, index) => {
            const descriptor = prevHtmlProps[index];

            if (descriptor === undefined) {
                Reflect.deleteProperty(htmlProto, name);
            } else {
                Object.defineProperty(htmlProto, name, descriptor);
            }
        });

        if (prevRect === undefined) {
            Reflect.deleteProperty(elProto, 'getBoundingClientRect');
        } else {
            Object.defineProperty(elProto, 'getBoundingClientRect', prevRect);
        }

        if (prevDocSelection === undefined) {
            Reflect.deleteProperty(document, 'getSelection');
        } else {
            Object.defineProperty(document, 'getSelection', prevDocSelection);
        }

        if (prevWinSelection === undefined) {
            Reflect.deleteProperty(window, 'getSelection');
        } else {
            Object.defineProperty(window, 'getSelection', prevWinSelection);
        }

        if (prevDocHasFocus === undefined) {
            Reflect.deleteProperty(document, 'hasFocus');
        } else {
            Object.defineProperty(document, 'hasFocus', prevDocHasFocus);
        }

        names.forEach((name, index) => {
            const gDesc = prevGlobals[index];
            const wDesc = prevWindow[index];

            if (gDesc === undefined) {
                Reflect.deleteProperty(globalThis, name);
            } else {
                Object.defineProperty(globalThis, name, gDesc);
            }

            if (wDesc === undefined) {
                Reflect.deleteProperty(window, name);
            } else {
                Object.defineProperty(window, name, wDesc);
            }
        });
    };
}

function fiberNameOf(fiber: Fiber): string | null {
    if (typeof fiber.type === 'function') {
        return (fiber.type as { name?: string }).name ?? null;
    }

    if (typeof fiber.type === 'object' && fiber.type !== null && 'type' in fiber.type) {
        const inner = (fiber.type as { type?: unknown }).type;

        if (typeof inner === 'function') {
            return (inner as { name?: string }).name ?? null;
        }
    }

    return null;
}

function createRenderTracker(container: object) {
    const key = Object.keys(container).find((name) => name.startsWith('__reactContainer$'))!;
    const seen = new WeakMap<Fiber, { props: unknown; state: unknown }>();
    const current = (): Fiber => ((container as Record<string, Fiber>)[key]!.stateNode as { current: Fiber }).current;

    const walk = (fiber: Fiber | null, rendered: Fiber[]): void => {
        for (let node = fiber; node !== null; node = node.sibling) {
            if (fiberNameOf(node) !== null) {
                const before = seen.get(node) ?? (node.alternate === null ? undefined : seen.get(node.alternate));

                if (before !== undefined && (before.props !== node.memoizedProps || before.state !== node.memoizedState)) {
                    rendered.push(node);
                }

                const record = { props: node.memoizedProps, state: node.memoizedState };
                seen.set(node, record);

                if (node.alternate !== null) {
                    seen.set(node.alternate, record);
                }
            }

            walk(node.child, rendered);
        }
    };

    return {
        snapshot(): void {
            walk(current(), []);
        },
        rendered(): Fiber[] {
            const list: Fiber[] = [];
            walk(current(), list);

            return list;
        }
    };
}

function createProfilerBucket() {
    const bucket: ProfilerSample = { commits: 0, actualDurationMs: 0, baseDurationMs: 0 };

    const onRender = (_id: string, _phase: 'mount' | 'update' | 'nested-update', actualDuration: number, baseDuration: number): void => {
        bucket.commits += 1;
        bucket.actualDurationMs += actualDuration;
        bucket.baseDurationMs += baseDuration;
    };

    const reset = (): void => {
        bucket.commits = 0;
        bucket.actualDurationMs = 0;
        bucket.baseDurationMs = 0;
    };

    return { bucket, onRender, reset };
}

function round(value: number, digits = 3): number {
    const factor = 10 ** digits;

    return Math.round(value * factor) / factor;
}

function percentile(values: readonly number[], ratio: number): number {
    if (values.length === 0) {
        return 0;
    }

    const sorted = [...values].sort((left, right) => left - right);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * ratio)));

    return sorted[index]!;
}

function median(values: readonly number[]): number {
    return percentile(values, 0.5);
}

function mean(values: readonly number[]): number {
    if (values.length === 0) {
        return 0;
    }

    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function countDomElements(root: Element): number {
    return root.querySelectorAll('*').length;
}

const CAPABILITIES: ProviderCapabilities = {
    chat: true,
    terminal: true,
    hooks: true,
    streamsToolOutput: true,
    diffs: 'before-after',
    attachments: true,
    mentions: true,
    denyReason: true,
    allowAlways: true,
    asyncQuestions: false,
    compaction: 'none',
    reportsCost: true,
    reportsContextWindow: true,
    reportsThinking: true,
    slashCommands: true,
    steer: true
};

const BENCH_PROVIDER: ProviderInfo = {
    kind: 'claude',
    name: 'Claude Code',
    installed: true,
    version: '2.1.0',
    models: [{ slug: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', legacy: false, isDefault: true, options: [] }],
    defaultModel: 'claude-sonnet-4-6',
    capabilities: CAPABILITIES,
    resumeCommand: 'claude --resume {id}'
} as ProviderInfo;

function createScope(): ChatScope {
    return {
        id: SCOPE_ID,
        keyOf: (chatId) => `${SCOPE_ID}/${chatId}`,
        owns: (key) => key.startsWith(`${SCOPE_ID}/`),
        transport: {
            status: 'open',
            request: async () => ({}),
            on: () => () => {},
            subscribeStatus: () => () => {}
        } as unknown as ChatScope['transport'],
        chats: {
            loadEarlier: async () => undefined,
            listSkills: async () => []
        } as unknown as ChatScope['chats']
    };
}

function createThreadInfo(activeTurnId: string | null, turns: number): ChatThreadInfo {
    return {
        chatId: CHAT_ID,
        provider: 'claude',
        cwd: '/workspace/project',
        agentSessionId: null,
        model: 'claude-sonnet-4-6',
        selection: { model: 'claude-sonnet-4-6', options: {} },
        runtimeMode: 'supervised',
        status: activeTurnId === null ? 'idle' : 'running',
        running: activeTurnId !== null,
        activeTurnId,
        slashCommands: [],
        usage: { turns, contextTokens: 64_200, contextWindow: 200_000, costUsd: 0.42 },
        background: []
    } as unknown as ChatThreadInfo;
}

function makeRichReply(turn: number): string {
    const mod = turn % 4;

    if (mod === 0) {
        return [
            `### Turn ${turn} Refactoring Summary`,
            '',
            `Updated \`src/modules/worker-${turn}.ts\` to isolate state transitions and keep row references stable during updates. The queue now batches non-structural updates before notifying subscribers.`,
            '',
            '- Preserved structural equality across unaffected turns in `deriveTimelineRows`.',
            '- Avoided unnecessary object allocation inside the hot loop.',
            '- Verified edge cases with synthetic regression coverage.',
            '',
            '```typescript',
            `export function reconcileTurn${turn}(items: readonly string[], active: string | null): number {`,
            '    let stable = 0;',
            '',
            '    for (let i = 0; i < items.length; i++) {',
            '        if (items[i] !== active) {',
            '            stable += 1;',
            '        }',
            '    }',
            '',
            '    return stable;',
            '}',
            '```',
            '',
            'All unit checks pass and the diff stays minimal.'
        ].join('\n');
    }

    if (mod === 1) {
        return [
            `Investigated the trace for step ${turn} across the rendering pipeline:`,
            '',
            '| Stage | Count | Notes |',
            '| --- | ---: | --- |',
            `| Parse | ${turn * 3} | Cached per settled block |`,
            `| Layout | ${turn * 2} | Virtualized viewport window |`,
            `| Commit | ${turn} | Memoized row boundaries |`,
            '',
            '1. Inspected store selectors for selector stability.',
            '2. Confirmed `keepUnchangedRows` reuses unchanged objects.',
            '3. Checked scroll anchoring when tail rows grow.'
        ].join('\n');
    }

    if (mod === 2) {
        return [
            `Completed verification for batch ${turn}. Here is the command output pattern we validated:`,
            '',
            '```bash',
            `bun test packages/core/src/batch-${turn}.test.ts`,
            '```',
            '',
            'No regressions were observed across the existing test suite, and memory usage remained flat after repeated mounts.'
        ].join('\n');
    }

    return [
        `Reviewed the proposal for iteration ${turn}.`,
        '',
        'The primary constraint is keeping render work proportional to the visible viewport rather than total thread history. By separating structural updates from live text deltas, older turns stay untouched while the active tail updates smoothly.'
    ].join('\n');
}

function makeCheckpointDiff(turn: number): ChatCheckpointDiff {
    const file = `src/services/handler-${turn}.ts`;

    const patch = [
        `--- a/${file}`,
        `+++ b/${file}`,
        '@@ -10,7 +10,9 @@ export function handleRequest(input: RequestContext): ResponseState {',
        '     const started = performance.now();',
        '-    const snapshot = readLegacyState(input.id);',
        '+    const snapshot = readIndexedState(input.id, input.revision);',
        '+    if (snapshot === null) {',
        '+        return emptyResponse(started);',
        '+    }',
        '     return buildResponse(snapshot, started);',
        ' }'
    ].join('\n');

    return {
        files: [{ path: file, kind: 'update', added: 4, deleted: 1, diff: patch }],
        truncated: false
    };
}

interface LongThreadFixture {
    turns: number;
    items: ChatThreadItem[];
}

/*
 * Builds a deterministic 150-turn thread (~540 items) with user messages, rich markdown replies,
 * tool-call runs, unified checkpoint diffs, thinking blocks, and subagents.
 * Rich items also appear in the last 12 turns so the virtualized tail viewport mounts them.
 */
function buildLongThread(turnCount = 150): LongThreadFixture {
    const items: ChatThreadItem[] = [];
    let clock = 1_700_000_000_000;

    for (let turn = 1; turn <= turnCount; turn++) {
        const turnId = `turn-${turn}`;
        const nearTail = turn > turnCount - 12;
        const hasTools = turn % 5 === 0 || nearTail;
        const hasThinking = turn % 10 === 0 || turn === turnCount - 2 || turn === turnCount;
        const hasDiff = turn % 15 === 0 || turn === turnCount - 1;
        const hasSubagent = turn % 30 === 0 || turn === turnCount - 3;

        const startedAt = clock;
        clock += 500;

        items.push({
            id: turnId,
            kind: 'turn',
            turnId,
            createdAt: startedAt,
            state: 'done',
            endedAt: startedAt + 4200,
            costUsd: 0.003,
            ...(hasDiff ? { checkpointDiff: makeCheckpointDiff(turn) } : {})
        });

        items.push({
            id: `user-${turn}`,
            kind: 'user',
            turnId,
            createdAt: clock,
            text: `Step ${turn}: inspect \`src/modules/worker-${turn}.ts\` and verify the incremental render path.`
        });
        clock += 200;

        if (hasThinking) {
            items.push({
                id: `think-${turn}`,
                kind: 'thinking',
                turnId,
                createdAt: clock,
                endedAt: clock + 900,
                text: `Checking dependencies for turn ${turn}.\n\n- Compare row structure stability.\n- Confirm markdown block memoization holds.`,
                streaming: false
            });
            clock += 900;
        }

        if (hasTools) {
            const calls = nearTail ? 2 : 1;

            for (let index = 0; index < calls; index++) {
                const toolId = `tool-${turn}-${index}`;

                items.push({
                    id: toolId,
                    kind: 'tool',
                    turnId,
                    createdAt: clock,
                    toolUseId: toolId,
                    name: index % 2 === 0 ? 'Read' : 'Bash',
                    input: index % 2 === 0 ? { file_path: `src/modules/worker-${turn}.ts` } : { command: `bun test src/modules/worker-${turn}.test.ts` },
                    output: index % 2 === 0 ? 'export const ready = true;\n' : '3 pass, 0 fail\n',
                    state: 'done',
                    parentToolUseId: null
                });
                clock += 250;
            }
        }

        if (hasSubagent) {
            const subId = `sub-${turn}`;

            items.push({
                id: subId,
                kind: 'subagent',
                turnId,
                createdAt: clock,
                toolUseId: subId,
                description: `Audit module ${turn}`,
                subagentType: 'Explore',
                prompt: `Inspect edge cases in module ${turn}`,
                background: false,
                status: 'done',
                startedAt: clock,
                finishedAt: clock + 400,
                summary: `Audited module ${turn}`,
                result: null,
                usage: null,
                lastTool: 'Grep',
                itemsTruncated: false
            });
            clock += 200;

            items.push({
                id: `sub-tool-${turn}`,
                kind: 'tool',
                turnId,
                createdAt: clock,
                toolUseId: `sub-tool-${turn}`,
                name: 'Grep',
                input: { pattern: `reconcileTurn${turn}`, path: 'src/' },
                output: `src/modules/worker-${turn}.ts:1:export function reconcileTurn${turn}`,
                state: 'done',
                parentToolUseId: subId
            });
            clock += 200;
        }

        items.push({
            id: `reply-${turn}`,
            kind: 'assistant',
            turnId,
            createdAt: clock,
            text: makeRichReply(turn),
            streaming: false
        });
        clock += 500;
    }

    return { turns: turnCount, items };
}

/* Builds a ~6 KB markdown reply split into exactly 100 deterministic deltas (~60 chars each). */
function buildStreamingDeltas(deltaCount = 100): { fullText: string; deltas: string[] } {
    const sections = [
        '## Streaming Pipeline Analysis\n\n',
        'We traced the live token path from the transport sink through store updates, block splitting, markdown parsing, and incremental syntax highlighting. Each layer isolates unchanged history so latency stays bounded even in long threads.\n\n',
        '### Key Observations\n\n',
        '- Store updates keep `structure` referentially identical once a reply holds text.\n',
        '- `ReplyMarkdown` splits prose at blank lines and keeps settled blocks cached.\n',
        '- Top-level fenced code blocks bypass markdown parsing and tokenize incrementally per line.\n',
        '- Word fade spans stay isolated to the growing tail block while streaming.\n\n',
        '### Incremental Reconciliation Example\n\n',
        '```typescript\n',
        'interface StreamCursor {\n',
        '    readonly offset: number;\n',
        '    readonly settledBlocks: number;\n',
        '    readonly openFence: boolean;\n',
        '}\n\n',
        'export function advanceCursor(source: string, previous: StreamCursor): StreamCursor {\n',
        '    let offset = previous.offset;\n',
        '    let settledBlocks = previous.settledBlocks;\n',
        '    let openFence = previous.openFence;\n\n',
        '    while (offset < source.length) {\n',
        '        const nextBreak = source.indexOf("\\n\\n", offset);\n',
        '        if (nextBreak === -1) {\n',
        '            break;\n',
        '        }\n',
        '        const segment = source.slice(offset, nextBreak);\n',
        '        if (segment.includes("```")) {\n',
        '            openFence = !openFence;\n',
        '        }\n',
        '        if (!openFence) {\n',
        '            settledBlocks += 1;\n',
        '        }\n',
        '        offset = nextBreak + 2;\n',
        '    }\n\n',
        '    return { offset, settledBlocks, openFence };\n',
        '}\n',
        '```\n\n',
        '### Benchmark Matrix\n\n',
        '| Workload | Target | Isolation Rule |\n',
        '| --- | --- | --- |\n',
        '| Initial Mount | 150 turns | Virtualized viewport window |\n',
        '| Token Stream | 100 deltas | Tail assistant row only |\n',
        '| Tool Stream | 60 updates | Active turn rows only |\n',
        '| Heavy Markdown | 15 KB + 8 fences | Block splitter + incremental lines |\n',
        '| Composer Typing | 50 keystrokes | Zero timeline row re-renders |\n\n',
        '### Verification Checklist\n\n',
        '1. Confirm `Timeline` does not re-render when `delta` events append text to an active reply.\n',
        '2. Verify `ReplyBlock` skips re-parsing settled paragraphs above the active block.\n',
        '3. Measure p50 and p95 per-delta commit duration across repeated runs.\n',
        '4. Inspect Shiki line tokenization inside open code fences as new lines arrive.\n\n',
        '```bash\n',
        'bun --conditions=source packages/agents-react/scripts/measure-chat-render.ts --runs=5\n',
        'bun run check\n',
        'bun run format:check\n',
        '```\n\n',
        '### Closing Summary\n\n',
        'All measured invariants hold cleanly under synthetic stress. Because the tail block grows monotonically, keeping block-level boundaries and line-level highlighter state avoids O(N^2) re-parsing as replies expand past several kilobytes. Follow-up optimizations can focus on reducing per-delta allocations in the reveal loop, minimizing object creation in markdown plugins, and keeping virtualizer measurements cheap when row heights expand across line wraps. Everything is ready for before-and-after profiling comparisons across upcoming optimization branches.\n\n',
        'Additional notes on steady-state behavior during multi-kilobyte streaming responses:\n',
        '- Paragraph breaks immediately seal the previous block so subsequent deltas touch only the final block.\n',
        '- Code fences stream line by line while preserving grammar state across newline boundaries.\n',
        '- Inline code, tables, lists, and headings remain formatted consistently as words appear.\n',
        '- Scroll anchoring pins to the bottom only when the reader has not scrolled away from the tail.\n'
    ];

    let fullText = sections.join('');

    while (fullText.length < 5950) {
        fullText +=
            '\nFurther diagnostic trace: confirmed stable row identities across consecutive frames with zero unexpected invalidations in ancestor components.\n';
    }

    const deltas: string[] = [];
    const baseSize = Math.floor(fullText.length / deltaCount);
    let cursor = 0;

    for (let i = 0; i < deltaCount; i++) {
        const end = i === deltaCount - 1 ? fullText.length : cursor + baseSize;
        deltas.push(fullText.slice(cursor, end));
        cursor = end;
    }

    return { fullText, deltas };
}

/* Builds a ~15 KB markdown document with 8 fenced code blocks across multiple languages. */
function buildHeavyMarkdown(): string {
    const blocks: Array<{ title: string; lang: string; code: string }> = [
        {
            title: '1. Store Reducer & Structural Snapshot',
            lang: 'typescript',
            code: [
                'export interface ThreadState {',
                '    readonly order: readonly string[];',
                '    readonly items: Readonly<Record<string, ThreadItem>>;',
                '    readonly structure: Readonly<Record<string, ThreadItem>>;',
                '}',
                '',
                'export function applyTextDelta(state: ThreadState, id: string, text: string): ThreadState {',
                '    const current = state.items[id];',
                '    if (!current || current.kind !== "assistant") {',
                '        return state;',
                '    }',
                '    const updated = { ...current, text: current.text + text };',
                '    const items = { ...state.items, [id]: updated };',
                '    return current.text === "" ? { ...state, items, structure: items } : { ...state, items };',
                '}'
            ].join('\n')
        },
        {
            title: '2. Memoized Timeline Row Boundary',
            lang: 'tsx',
            code: [
                'import { memo } from "react";',
                '',
                'interface RowShellProps {',
                '    readonly id: string;',
                '    readonly index: number;',
                '    readonly top: number;',
                '    readonly body: string;',
                '}',
                '',
                'export const RowShell = memo(function RowShell({ id, index, top, body }: RowShellProps) {',
                '    return (',
                '        <article data-item-id={id} data-index={index} style={{ transform: `translateY(${top}px)` }}>',
                '            <div className="prose text-sm">{body}</div>',
                '        </article>',
                '    );',
                '});'
            ].join('\n')
        },
        {
            title: '3. Virtualizer Window Calculation',
            lang: 'javascript',
            code: [
                'export function visibleRange(heights, scrollTop, viewportHeight, overscan) {',
                '    let offset = 0;',
                '    let start = 0;',
                '    while (start < heights.length && offset + heights[start] < scrollTop) {',
                '        offset += heights[start];',
                '        start += 1;',
                '    }',
                '    let end = start;',
                '    let covered = 0;',
                '    while (end < heights.length && covered < viewportHeight) {',
                '        covered += heights[end];',
                '        end += 1;',
                '    }',
                '    return { start: Math.max(0, start - overscan), end: Math.min(heights.length, end + overscan) };',
                '}'
            ].join('\n')
        },
        {
            title: '4. Package Export Configuration',
            lang: 'json',
            code: JSON.stringify(
                {
                    name: '@adecore/bench-fixture',
                    version: '1.0.0',
                    type: 'module',
                    exports: {
                        '.': { source: './src/index.ts', types: './dist/index.d.ts', default: './dist/index.js' },
                        './ui': { source: './src/ui/index.ts', types: './dist/ui/index.d.ts', default: './dist/ui/index.js' }
                    },
                    sideEffects: ['*.css']
                },
                null,
                4
            )
        },
        {
            title: '5. Profiling Runner Command',
            lang: 'bash',
            code: [
                '#!/usr/bin/env bash',
                'set -euo pipefail',
                '',
                'for run in 1 2 3; do',
                '    echo "Running benchmark iteration ${run}"',
                '    bun --conditions=source packages/agents-react/scripts/measure-chat-render.ts --runs=5 > "/tmp/bench-${run}.json"',
                'done'
            ].join('\n')
        },
        {
            title: '6. Chat Column Layout Rules',
            lang: 'css',
            code: [
                '.chat-column {',
                '    position: relative;',
                '    display: flex;',
                '    flex-direction: column;',
                '    min-height: 0;',
                '    contain: layout style;',
                '}',
                '',
                '.chat-code pre {',
                '    margin: 0;',
                '    overflow: auto;',
                '    font-family: var(--font-mono);',
                '}'
            ].join('\n')
        },
        {
            title: '7. Accessible Thread Structure Markup',
            lang: 'html',
            code: [
                '<section class="chat-column" aria-label="Conversation">',
                '    <div class="chat-scroll" tabindex="0">',
                '        <article data-item-id="reply-1">',
                '            <h3 class="sr-only">Assistant</h3>',
                '            <p>Rendered output with preserved semantics.</p>',
                '        </article>',
                '    </div>',
                '</section>'
            ].join('\n')
        },
        {
            title: '8. Incremental Line Tokenizer Wrapper',
            lang: 'typescript',
            code: [
                'export class LineAccumulator<TState> {',
                '    private stableSource = "";',
                '    private cachedLines: string[][] = [];',
                '    private state: TState | undefined;',
                '',
                '    constructor(private readonly tokenize: (chunk: string, state?: TState) => { lines: string[][]; state?: TState }) {}',
                '',
                '    push(source: string, complete: boolean): string[][] {',
                '        const boundary = complete ? source.length : source.lastIndexOf("\\n") + 1;',
                '        const prefix = source.slice(0, boundary);',
                '        if (!prefix.startsWith(this.stableSource)) {',
                '            this.stableSource = "";',
                '            this.cachedLines = [];',
                '            this.state = undefined;',
                '        }',
                '        const delta = prefix.slice(this.stableSource.length);',
                '        if (delta.length > 0) {',
                '            const next = this.tokenize(delta, this.state);',
                '            this.cachedLines = [...this.cachedLines, ...next.lines];',
                '            this.state = next.state;',
                '            this.stableSource = prefix;',
                '        }',
                '        return complete ? this.cachedLines : [...this.cachedLines, ...this.tokenize(source.slice(boundary), this.state).lines];',
                '    }',
                '}'
            ].join('\n')
        }
    ];

    const parts: string[] = [
        '# Architecture Deep Dive: High-Throughput Chat Rendering',
        '',
        'This document captures the end-to-end rendering design for long-running interactive agent conversations. Every section below mirrors realistic assistant output with structured prose, inline code spans, bullet lists, tables, and fenced source excerpts.',
        ''
    ];

    for (const [index, block] of blocks.entries()) {
        parts.push(
            `## ${block.title}`,
            '',
            `Section ${index + 1} describes how \`packages/agents-react/src/chat/ui\` keeps frame times predictable under sustained streaming load. Instead of invalidating the entire transcript when a single item mutates, each boundary checks object identity and restricts DOM mutations to the active tail.`,
            '',
            `- Keeps **reference stability** across unchanged rows in \`keepUnchangedRows\` (stage ${index + 1}).`,
            `- Avoids re-parsing settled markdown blocks when the active block grows with \`createMarkdownBlockSplitter\`.`,
            `- Reuses grammar states inside \`IncrementalLines\` so long code fences stay O(delta) per frame.`,
            '',
            '| Metric | Baseline Expectation | Guardrail |',
            '| --- | --- | --- |',
            `| Stage ${index + 1} parse | Single pass per block | Cached by variant + text |`,
            `| Stage ${index + 1} commit | Scoped to mutated leaf | Verified via React Profiler |`,
            '',
            `\`\`\`${block.lang}`,
            block.code,
            '```',
            '',
            `> Note ${index + 1}: When profiling changes, compare both cold-cache initial render cost and steady-state incremental update latency so cache hits do not mask structural regressions.`,
            ''
        );
    }

    let document = parts.join('\n');

    while (document.length < 15_200) {
        document +=
            '\nAdditional verification note: ensure all profiler runs reset markdown and token caches before timing initial mount while keeping grammar binaries preloaded.\n';
    }

    return document;
}

/* Builds a realistic 400-line unified diff (with full old/new source texts) across multiple hunks. */
function buildUnifiedDiff400(): {
    change: { path: string; kind: 'update'; diff: string };
    contents: { old: string; new: string };
    diffLines: number;
} {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    const patchLines: string[] = ['--- a/src/chat/render-pipeline.ts', '+++ b/src/chat/render-pipeline.ts'];

    // 10 hunks totaling 400 diff lines (2 file headers + 10 hunk headers + 388 body lines).
    const hunkCount = 10;
    let oldLineNo = 1;
    let newLineNo = 1;

    for (let hunk = 0; hunk < hunkCount; hunk++) {
        // Unchanged gap between hunks in full file snapshots.
        for (let gap = 0; gap < 8; gap++) {
            const line = `// Section ${hunk} shared context line ${gap}`;
            oldLines.push(line);
            newLines.push(line);
            oldLineNo += 1;
            newLineNo += 1;
        }

        const hunkOldStart = oldLineNo;
        const hunkNewStart = newLineNo;
        const body: string[] = [];
        let oldCount = 0;
        let newCount = 0;

        for (let step = 0; step < 3; step++) {
            const ctx = `export function stage${hunk}_${step}(rows: readonly number[], limit: number): number {`;
            oldLines.push(ctx);
            newLines.push(ctx);
            body.push(` ${ctx}`);
            oldCount += 1;
            newCount += 1;
            oldLineNo += 1;
            newLineNo += 1;

            for (let inner = 0; inner < 4; inner++) {
                const removed = `    const legacyValue${inner} = rows.filter((entry) => entry > ${inner}).reduce((sum, entry) => sum + entry, 0);`;
                const added = `    const indexedValue${inner} = sumAboveThreshold(rows, ${inner}, limit);`;
                oldLines.push(removed);
                newLines.push(added);
                body.push(`-${removed}`);
                body.push(`+${added}`);
                oldCount += 1;
                newCount += 1;
                oldLineNo += 1;
                newLineNo += 1;
            }

            const addedExtra = `    return Math.min(limit, indexedValue0 + indexedValue1 + indexedValue2 + indexedValue3);`;
            const removedExtra = `    return Math.min(limit, legacyValue0 + legacyValue1 + legacyValue2 + legacyValue3);`;
            oldLines.push(removedExtra);
            newLines.push(addedExtra);
            body.push(`-${removedExtra}`);
            body.push(`+${addedExtra}`);
            oldCount += 1;
            newCount += 1;
            oldLineNo += 1;
            newLineNo += 1;

            const close = '}';
            oldLines.push(close);
            newLines.push(close);
            body.push(` ${close}`);
            oldCount += 1;
            newCount += 1;
            oldLineNo += 1;
            newLineNo += 1;

            if (step < 2 || hunk < 8) {
                const blank = `// End of stage ${hunk}_${step}`;
                oldLines.push(blank);
                newLines.push(blank);
                body.push(` ${blank}`);
                oldCount += 1;
                newCount += 1;
                oldLineNo += 1;
                newLineNo += 1;
            }
        }

        patchLines.push(`@@ -${hunkOldStart},${oldCount} +${hunkNewStart},${newCount} @@`);
        patchLines.push(...body);
    }

    const diff = `${patchLines.join('\n')}\n`;

    return {
        change: { path: 'src/chat/render-pipeline.ts', kind: 'update', diff },
        contents: { old: `${oldLines.join('\n')}\n`, new: `${newLines.join('\n')}\n` },
        diffLines: patchLines.length
    };
}

function estimateRowHeight(rowKind: string): number {
    switch (rowKind) {
        case 'assistant':
            return 180;
        case 'user':
            return 68;
        case 'work-live':
            return 96;
        case 'changed-files':
            return 48;
        case 'subagent':
            return 44;
        default:
            return 32;
    }
}

function makeLayoutForRows(rowKinds: () => readonly string[], composerHeight: number): LayoutModel {
    return {
        rowHeightAt(index) {
            const kind = rowKinds()[index];

            return kind === undefined ? 48 : estimateRowHeight(kind);
        },
        totalRowHeight() {
            let total = 0;

            for (const kind of rowKinds()) {
                total += estimateRowHeight(kind);
            }

            return total;
        },
        composerHeight
    };
}

async function createColdCodeHost(sharedShiki: Highlighter, editorEngine?: EditorEngine): Promise<Partial<ChatHost>> {
    // A fresh loader function creates a fresh TokenCache per measured run while reusing preloaded Shiki grammars.
    const loadShiki = async (): Promise<Highlighter> => sharedShiki;
    const hl = codeHighlighter(loadShiki);
    await Promise.all([hl.loadTheme(SHIKI_THEME, []), ...SHIKI_LANGS.map((lang) => hl.loadLanguage(lang))]);

    return {
        code: {
            useMode: () => 'light',
            useThemes: () => ({ light: SHIKI_THEME, dark: SHIKI_THEME }),
            custom: [],
            highlighter: loadShiki,
            ...(editorEngine === undefined ? {} : { editor: async () => editorEngine })
        }
    };
}

function createContainer(): HTMLDivElement {
    const element = document.createElement('div');
    document.body.append(element);

    return element;
}

function countFibersByName(fibers: readonly Fiber[]): Record<string, number> {
    const counts: Record<string, number> = {};

    for (const fiber of fibers) {
        const name = fiberNameOf(fiber);

        if (name !== null) {
            counts[name] = (counts[name] ?? 0) + 1;
        }
    }

    return counts;
}

function countNonTailRowCommits(fibers: readonly Fiber[], tailTurnId: string): number {
    let count = 0;

    for (const fiber of fibers) {
        if (fiberNameOf(fiber) !== 'ThreadRow') {
            continue;
        }

        const row = fiber.memoizedProps?.row as
            | { id?: string; turnId?: string; item?: { turnId?: string | null }; tool?: { turnId?: string | null } }
            | undefined;
        const rowId = row?.id ?? '';
        const turnId = row?.turnId ?? row?.item?.turnId ?? row?.tool?.turnId ?? null;

        if (turnId !== tailTurnId && !rowId.includes(tailTurnId)) {
            count += 1;
        }
    }

    return count;
}

const EMPTY_SET = new Set<string>();

function createComposerNode(info: ChatThreadInfo, focused = false): ReactNode {
    return createElement(Composer, {
        chatId: CHAT_ID,
        info,
        focused,
        disabled: false,
        readOnly: false,
        providerFixed: false,
        onSend: () => undefined,
        onRetarget: async () => undefined
    });
}

/* Workload 1: Long Thread Initial Mount (150 turns / ~530 items). */
async function measureLongThreadMount(sharedShiki: Highlighter, fixture: LongThreadFixture) {
    forgetParsedMarkdown();
    writeDraft(CHAT_ID, EMPTY_DRAFT);
    const host = await createColdCodeHost(sharedShiki);
    const scope = createScope();
    const info = createThreadInfo(null, fixture.turns);
    const derived = deriveTimelineRows(fixture.items, {
        expandedGroups: EMPTY_SET,
        expandedTurns: EMPTY_SET,
        expandedSubagents: EMPTY_SET,
        activeTurnId: null
    });
    const rowKinds = derived.map((row) => row.kind);
    const clock = new ManualClock();
    const restoreShims = installLayoutShims(
        makeLayoutForRows(() => rowKinds, 96),
        clock
    );
    const container = createContainer();
    const root = createRoot(container);
    const profiler = createProfilerBucket();

    try {
        useProvidersStore.getState().setProviders(SCOPE_ID, [BENCH_PROVIDER]);
        useChats.getState().reset(CHAT_KEY, info, fixture.items);

        const started = performance.now();

        await act(async () => {
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(
                            'div',
                            { className: 'chat-column' },
                            createElement(
                                Profiler,
                                { id: 'timeline-mount', onRender: profiler.onRender },
                                createElement(Timeline, { chatId: CHAT_ID, composer: createComposerNode(info) })
                            )
                        )
                    )
                )
            );
        });

        const wallMs = performance.now() - started;
        const domElements = countDomElements(container);
        const mountedRows = container.querySelectorAll('[data-index]').length;

        // Pure JS CPU measurement of deriveTimelineRows + keepUnchangedRows on the same thread.
        const deriveStart = performance.now();
        const freshRows = deriveTimelineRows(fixture.items, {
            expandedGroups: EMPTY_SET,
            expandedTurns: EMPTY_SET,
            expandedSubagents: EMPTY_SET,
            activeTurnId: null
        });
        const deriveTimelineRowsMs = performance.now() - deriveStart;

        const keepStart = performance.now();
        keepUnchangedRows(derived, freshRows);
        const keepUnchangedRowsMs = performance.now() - keepStart;

        return {
            turns: fixture.turns,
            items: fixture.items.length,
            derivedRows: derived.length,
            wallMs,
            profilerCommits: profiler.bucket.commits,
            profilerActualDurationMs: profiler.bucket.actualDurationMs,
            profilerBaseDurationMs: profiler.bucket.baseDurationMs,
            domElements,
            mountedRows,
            deriveTimelineRowsMs,
            keepUnchangedRowsMs
        };
    } finally {
        await act(async () => root.unmount());
        container.remove();
        writeDraft(CHAT_ID, EMPTY_DRAFT);
        useChats.getState().forget(CHAT_KEY);
        useProvidersStore.getState().forget(SCOPE_ID);
        restoreShims();
    }
}

/* Workload 2: Live Streaming Token Burst (100 deltas growing to ~6 KB markdown at the tail of a 150-turn thread). */
async function measureStreamingTokenBurst(sharedShiki: Highlighter, fixture: LongThreadFixture, stream: { fullText: string; deltas: string[] }) {
    forgetParsedMarkdown();
    writeDraft(CHAT_ID, EMPTY_DRAFT);
    const host = await createColdCodeHost(sharedShiki);
    const scope = createScope();
    const tailTurnId = `turn-${fixture.turns + 1}`;
    const streamItemId = `reply-${fixture.turns + 1}`;
    const baseTime = 1_700_005_000_000;

    const initialItems: ChatThreadItem[] = [
        ...fixture.items,
        { id: tailTurnId, kind: 'turn', turnId: tailTurnId, createdAt: baseTime, state: 'running', endedAt: null, costUsd: 0 },
        { id: `user-${fixture.turns + 1}`, kind: 'user', turnId: tailTurnId, createdAt: baseTime + 10, text: 'Summarize the rendering architecture.' },
        { id: streamItemId, kind: 'assistant', turnId: tailTurnId, createdAt: baseTime + 20, text: '', streaming: true }
    ];

    const info = createThreadInfo(tailTurnId, fixture.turns + 1);
    const derived = deriveTimelineRows(initialItems, {
        expandedGroups: EMPTY_SET,
        expandedTurns: EMPTY_SET,
        expandedSubagents: EMPTY_SET,
        activeTurnId: tailTurnId
    });
    const rowKinds = derived.map((row) => row.kind);
    const clock = new ManualClock();
    const restoreShims = installLayoutShims(
        makeLayoutForRows(() => rowKinds, 96),
        clock
    );
    const container = createContainer();
    const root = createRoot(container);
    const profiler = createProfilerBucket();

    try {
        useProvidersStore.getState().setProviders(SCOPE_ID, [BENCH_PROVIDER]);
        useChats.getState().reset(CHAT_KEY, info, initialItems);

        await act(async () => {
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(
                            'div',
                            { className: 'chat-column' },
                            createElement(
                                Profiler,
                                { id: 'timeline-stream', onRender: profiler.onRender },
                                createElement(Timeline, { chatId: CHAT_ID, composer: createComposerNode(info) })
                            )
                        )
                    )
                )
            );
        });

        if (container.querySelector(`[data-item-id="${streamItemId}"]`) === null) {
            throw new Error(`Streaming benchmark expected tail row ${streamItemId} to be mounted in the viewport.`);
        }

        const tracker = createRenderTracker(container);
        tracker.snapshot();
        profiler.reset();

        const deltaTimes: number[] = [];
        const allRenderedFibers: Fiber[] = [];
        const burstStart = performance.now();

        for (const delta of stream.deltas) {
            const stepStart = performance.now();

            await act(async () => {
                useChats.getState().apply(CHAT_KEY, { type: 'delta', itemId: streamItemId, text: delta });
                // Advance the reveal animation clock so useRevealedText reveals incoming tokens into ReplyMarkdown.
                clock.step(100);
            });

            deltaTimes.push(performance.now() - stepStart);
            allRenderedFibers.push(...tracker.rendered());
        }

        const totalWallMs = performance.now() - burstStart;
        const revealedNode = container.querySelector(`[data-item-id="${streamItemId}"]`);
        const revealedChars = revealedNode?.textContent?.length ?? 0;

        if (revealedChars < 3000) {
            throw new Error(`Streaming benchmark revealed too little text (${revealedChars} chars); reveal loop may be stalled.`);
        }

        const fiberCounts = countFibersByName(allRenderedFibers);
        const nonTailRowCommits = countNonTailRowCommits(allRenderedFibers, tailTurnId);

        // Pure JS hot-function benchmarks over the exact same 100 deltas.
        const cleanItems = Object.fromEntries(initialItems.map((item) => [item.id, item]));
        let storeState = {
            info,
            items: cleanItems,
            structure: cleanItems,
            order: initialItems.map((item) => item.id)
        };

        const applyStart = performance.now();

        for (const delta of stream.deltas) {
            storeState = applyEvent(storeState, { type: 'delta', itemId: streamItemId, text: delta });
        }

        const applyEventTotalMs = performance.now() - applyStart;

        const deriveStart = performance.now();
        deriveTimelineRows(
            storeState.order.map((id) => storeState.structure[id]!),
            {
                expandedGroups: EMPTY_SET,
                expandedTurns: EMPTY_SET,
                expandedSubagents: EMPTY_SET,
                activeTurnId: tailTurnId
            }
        );
        const deriveTimelineRowsOnceMs = performance.now() - deriveStart;

        const splitter = createMarkdownBlockSplitter();
        let accumulated = '';
        let splitMs = 0;
        let parseMs = 0;
        const remarkPlugins = [remarkGfm];
        const rehypePlugins = [rehypeFadeWords];

        for (const delta of stream.deltas) {
            accumulated += delta;
            const splitStart = performance.now();
            const blocks = splitter(accumulated);
            splitMs += performance.now() - splitStart;

            const tailBlock = blocks.at(-1);

            if (tailBlock !== undefined && tailBlock.fence === undefined) {
                const parseStart = performance.now();
                parseMarkdown(null, { remarkPlugins, rehypePlugins, children: tailBlock.text });
                parseMs += performance.now() - parseStart;
            }
        }

        return {
            deltas: stream.deltas.length,
            totalChars: stream.fullText.length,
            revealedChars,
            totalWallMs,
            deltaP50Ms: percentile(deltaTimes, 0.5),
            deltaP95Ms: percentile(deltaTimes, 0.95),
            deltaMeanMs: mean(deltaTimes),
            profilerCommits: profiler.bucket.commits,
            profilerActualDurationMs: profiler.bucket.actualDurationMs,
            profilerBaseDurationMs: profiler.bucket.baseDurationMs,
            fiberCommits: {
                total: allRenderedFibers.length,
                timeline: fiberCounts.Timeline ?? 0,
                threadRow: fiberCounts.ThreadRow ?? 0,
                assistantRow: fiberCounts.AssistantRow ?? 0,
                replyMarkdown: fiberCounts.ReplyMarkdown ?? 0,
                replyBlock: fiberCounts.ReplyBlock ?? 0,
                replyFence: fiberCounts.ReplyFence ?? 0,
                codeBlock: fiberCounts.CodeBlock ?? 0,
                nonTailRow: nonTailRowCommits
            },
            hotJs: {
                applyEventTotalMs,
                deriveTimelineRowsOnceMs,
                splitMarkdownBlocksTotalMs: splitMs,
                parseMarkdownTailTotalMs: parseMs
            }
        };
    } finally {
        await act(async () => root.unmount());
        container.remove();
        writeDraft(CHAT_ID, EMPTY_DRAFT);
        useChats.getState().forget(CHAT_KEY);
        useProvidersStore.getState().forget(SCOPE_ID);
        restoreShims();
    }
}

/* Workload 3: Tool-Call Streaming Burst (60 updates: 10 tools x [start, 4 output deltas, finish]). */
async function measureToolCallStreamingBurst(sharedShiki: Highlighter, fixture: LongThreadFixture) {
    forgetParsedMarkdown();
    writeDraft(CHAT_ID, EMPTY_DRAFT);
    const host = await createColdCodeHost(sharedShiki);
    const scope = createScope();
    const tailTurnId = `turn-${fixture.turns + 1}`;
    const baseTime = 1_700_006_000_000;
    const anchorToolId = 'live-tool-anchor';

    const initialItems: ChatThreadItem[] = [
        ...fixture.items,
        { id: tailTurnId, kind: 'turn', turnId: tailTurnId, createdAt: baseTime, state: 'running', endedAt: null, costUsd: 0 },
        { id: `user-${fixture.turns + 1}`, kind: 'user', turnId: tailTurnId, createdAt: baseTime + 10, text: 'Run the test suite and inspect failures.' },
        {
            id: anchorToolId,
            kind: 'tool',
            turnId: tailTurnId,
            createdAt: baseTime + 20,
            toolUseId: anchorToolId,
            name: 'Bash',
            input: { command: 'bun run typecheck' },
            output: 'ok\n',
            state: 'done',
            parentToolUseId: null
        }
    ];

    const info = createThreadInfo(tailTurnId, fixture.turns + 1);
    const expandedGroups = new Set<string>([`group-${anchorToolId}`]);
    let currentRowKinds = deriveTimelineRows(initialItems, {
        expandedGroups,
        expandedTurns: EMPTY_SET,
        expandedSubagents: EMPTY_SET,
        activeTurnId: tailTurnId
    }).map((row) => row.kind);

    const clock = new ManualClock();
    const restoreShims = installLayoutShims(
        makeLayoutForRows(() => currentRowKinds, 96),
        clock
    );
    const container = createContainer();
    const root = createRoot(container);
    const profiler = createProfilerBucket();

    // Build 60 deterministic updates: 10 tools x (1 start + 4 live output deltas + 1 done).
    const events: ChatThreadEvent[] = [];
    const toolNames = ['Bash', 'Read', 'Grep', 'Edit'] as const;

    for (let toolIndex = 0; toolIndex < 10; toolIndex++) {
        const id = `live-tool-${toolIndex}`;
        const name = toolNames[toolIndex % toolNames.length]!;
        const createdAt = baseTime + 100 + toolIndex * 500;

        const input =
            name === 'Bash'
                ? { command: `bun test packages/core/src/suite-${toolIndex}.test.ts` }
                : name === 'Read'
                  ? { file_path: `packages/core/src/module-${toolIndex}.ts` }
                  : name === 'Grep'
                    ? { pattern: `handleCase${toolIndex}`, path: 'packages/core/src' }
                    : { file_path: `packages/core/src/module-${toolIndex}.ts`, old_string: 'oldValue', new_string: 'newValue' };

        events.push({
            type: 'item',
            item: {
                id,
                kind: 'tool',
                turnId: tailTurnId,
                createdAt,
                toolUseId: id,
                name,
                input,
                output: '',
                state: 'running',
                parentToolUseId: null,
                progress: { startedAt: createdAt, description: `Running ${name} #${toolIndex}`, output: '' }
            }
        });

        for (let chunk = 0; chunk < 4; chunk++) {
            events.push({
                type: 'delta',
                itemId: id,
                text: `[${name} #${toolIndex}] step ${chunk + 1}/4: processed ${(chunk + 1) * 25} entries without error\n`
            });
        }

        events.push({
            type: 'item',
            item: {
                id,
                kind: 'tool',
                turnId: tailTurnId,
                createdAt,
                toolUseId: id,
                name,
                input,
                output: `Completed ${name} #${toolIndex}: 4/4 steps passed.\n`,
                state: 'done',
                parentToolUseId: null
            }
        });
    }

    try {
        useProvidersStore.getState().setProviders(SCOPE_ID, [BENCH_PROVIDER]);
        useChats.getState().reset(CHAT_KEY, info, initialItems);

        await act(async () => {
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(
                            'div',
                            { className: 'chat-column' },
                            createElement(
                                Profiler,
                                { id: 'timeline-tools', onRender: profiler.onRender },
                                createElement(Timeline, { chatId: CHAT_ID, composer: createComposerNode(info) })
                            )
                        )
                    )
                )
            );
        });

        // Expand the tail tool group so WorkLiveRow and AnsiOutput render live streaming updates.
        const groupButton = container.querySelector<HTMLButtonElement>(`[data-item-id="group-${anchorToolId}"] button[aria-expanded="false"]`);

        if (groupButton === null) {
            throw new Error(`Tool-call benchmark expected tail group button group-${anchorToolId} to be mounted in the viewport.`);
        }

        await act(async () => {
            groupButton.click();
        });

        const tracker = createRenderTracker(container);
        tracker.snapshot();
        profiler.reset();

        const updateTimes: number[] = [];
        const allRenderedFibers: Fiber[] = [];
        const burstStart = performance.now();

        for (const event of events) {
            const stepStart = performance.now();

            await act(async () => {
                useChats.getState().apply(CHAT_KEY, event);
            });

            updateTimes.push(performance.now() - stepStart);
            allRenderedFibers.push(...tracker.rendered());

            const latest = useChats.getState().byKey[CHAT_KEY];

            if (event.type === 'item' && latest !== undefined) {
                currentRowKinds = deriveTimelineRows(
                    latest.order.map((id) => latest.structure[id]!),
                    {
                        expandedGroups,
                        expandedTurns: EMPTY_SET,
                        expandedSubagents: EMPTY_SET,
                        activeTurnId: tailTurnId
                    }
                ).map((row) => row.kind);
            }
        }

        const totalWallMs = performance.now() - burstStart;
        const fiberCounts = countFibersByName(allRenderedFibers);
        const nonTailRowCommits = countNonTailRowCommits(allRenderedFibers, tailTurnId);

        if ((fiberCounts.WorkLiveRow ?? 0) === 0) {
            throw new Error('Tool-call benchmark expected WorkLiveRow commits while streaming tool outputs.');
        }

        // Pure JS CPU timing of deriveTimelineRows + keepUnchangedRows across the 20 structural updates.
        const cleanItems = Object.fromEntries(initialItems.map((item) => [item.id, item]));
        let simState = {
            info,
            items: cleanItems,
            structure: cleanItems,
            order: initialItems.map((item) => item.id)
        };
        const keeper = createRowKeeper();
        keeper(
            deriveTimelineRows(
                simState.order.map((id) => simState.structure[id]!),
                { expandedGroups, expandedTurns: EMPTY_SET, expandedSubagents: EMPTY_SET, activeTurnId: tailTurnId }
            )
        );
        let deriveTotalMs = 0;
        let keepTotalMs = 0;

        for (const event of events) {
            const beforeStructure = simState.structure;
            simState = applyEvent(simState, event);

            if (simState.structure !== beforeStructure) {
                const ordered = simState.order.map((id) => simState.structure[id]!);
                const dStart = performance.now();
                const nextRows = deriveTimelineRows(ordered, {
                    expandedGroups,
                    expandedTurns: EMPTY_SET,
                    expandedSubagents: EMPTY_SET,
                    activeTurnId: tailTurnId
                });
                deriveTotalMs += performance.now() - dStart;

                const kStart = performance.now();
                keeper(nextRows);
                keepTotalMs += performance.now() - kStart;
            }
        }

        return {
            updates: events.length,
            structuralUpdates: events.filter((event) => event.type === 'item').length,
            outputDeltas: events.filter((event) => event.type === 'delta').length,
            totalWallMs,
            updateP50Ms: percentile(updateTimes, 0.5),
            updateP95Ms: percentile(updateTimes, 0.95),
            updateMeanMs: mean(updateTimes),
            profilerCommits: profiler.bucket.commits,
            profilerActualDurationMs: profiler.bucket.actualDurationMs,
            profilerBaseDurationMs: profiler.bucket.baseDurationMs,
            fiberCommits: {
                total: allRenderedFibers.length,
                timeline: fiberCounts.Timeline ?? 0,
                threadRow: fiberCounts.ThreadRow ?? 0,
                workGroupRow: fiberCounts.WorkGroupRow ?? 0,
                workLiveRow: fiberCounts.WorkLiveRow ?? 0,
                workRow: fiberCounts.WorkRow ?? 0,
                workingRow: fiberCounts.WorkingRow ?? 0,
                ansiOutput: fiberCounts.AnsiOutput ?? 0,
                nonTailRow: nonTailRowCommits
            },
            hotJs: {
                deriveTimelineRowsTotalMs: deriveTotalMs,
                keepUnchangedRowsTotalMs: keepTotalMs
            }
        };
    } finally {
        await act(async () => root.unmount());
        container.remove();
        writeDraft(CHAT_ID, EMPTY_DRAFT);
        useChats.getState().forget(CHAT_KEY);
        useProvidersStore.getState().forget(SCOPE_ID);
        restoreShims();
    }
}

/* Workload 4: Heavy Markdown (15 KB, 8 fenced code blocks) + 400-line UnifiedDiff render. */
async function measureHeavyMarkdownAndDiff(sharedShiki: Highlighter, heavyMarkdown: string, diffFixture: ReturnType<typeof buildUnifiedDiff400>) {
    forgetParsedMarkdown();
    const editorEngine = createSmartEditorEngine({ tokenizer: async () => null });
    const host = await createColdCodeHost(sharedShiki, editorEngine);
    const scope = createScope();
    const clock = new ManualClock();
    const restoreShims = installLayoutShims(
        makeLayoutForRows(() => [], 0),
        clock
    );

    const mdContainer = createContainer();
    const mdRoot = createRoot(mdContainer);
    const mdProfiler = createProfilerBucket();

    const diffContainer = createContainer();
    const diffRoot = createRoot(diffContainer);
    const diffProfiler = createProfilerBucket();

    try {
        const mdStart = performance.now();

        await act(async () => {
            mdRoot.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(
                            Profiler,
                            { id: 'heavy-markdown', onRender: mdProfiler.onRender },
                            createElement(ReplyMarkdown, { text: heavyMarkdown, streaming: false })
                        )
                    )
                )
            );
        });

        const mdWallMs = performance.now() - mdStart;
        const mdDomElements = countDomElements(mdContainer);
        const codeBlockCount = mdContainer.querySelectorAll('.chat-code').length;

        const diffStart = performance.now();

        await act(async () => {
            diffRoot.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(
                            Profiler,
                            { id: 'heavy-diff', onRender: diffProfiler.onRender },
                            createElement(UnifiedDiff, { change: diffFixture.change, contents: diffFixture.contents })
                        )
                    )
                )
            );
        });

        const diffWallMs = performance.now() - diffStart;
        const diffDomElements = countDomElements(diffContainer);
        const diffOmitted = diffContainer.querySelector('[data-diff-omitted]') !== null;
        const diffUnavailable = diffContainer.querySelector('[data-diff-unavailable]') !== null;

        if (diffOmitted || diffUnavailable) {
            throw new Error(`UnifiedDiff benchmark failed to render real diff (omitted=${diffOmitted}, unavailable=${diffUnavailable}).`);
        }

        // Pure JS hot-function CPU times.
        forgetParsedMarkdown();
        const splitStart = performance.now();
        const blocks = splitMarkdownBlocks(heavyMarkdown);
        const splitMarkdownBlocksMs = performance.now() - splitStart;

        const parseStart = performance.now();

        for (const block of blocks) {
            if (block.fence === undefined) {
                parseMarkdown('bench-heavy', { remarkPlugins: [remarkGfm], children: block.text });
            }
        }

        const parseMarkdownMs = performance.now() - parseStart;

        const patchStart = performance.now();
        diffDocument(parsePatch(diffFixture.change.diff), diffFixture.contents, false);
        const parsePatchAndDiffDocMs = performance.now() - patchStart;

        return {
            markdown: {
                bytes: heavyMarkdown.length,
                codeBlocks: codeBlockCount,
                wallMs: mdWallMs,
                profilerCommits: mdProfiler.bucket.commits,
                profilerActualDurationMs: mdProfiler.bucket.actualDurationMs,
                profilerBaseDurationMs: mdProfiler.bucket.baseDurationMs,
                domElements: mdDomElements,
                hotJs: {
                    splitMarkdownBlocksMs,
                    parseMarkdownMs
                }
            },
            unifiedDiff: {
                diffLines: diffFixture.diffLines,
                wallMs: diffWallMs,
                profilerCommits: diffProfiler.bucket.commits,
                profilerActualDurationMs: diffProfiler.bucket.actualDurationMs,
                profilerBaseDurationMs: diffProfiler.bucket.baseDurationMs,
                domElements: diffDomElements,
                hotJs: {
                    parsePatchAndDiffDocMs
                }
            },
            totalWallMs: mdWallMs + diffWallMs,
            totalActualDurationMs: mdProfiler.bucket.actualDurationMs + diffProfiler.bucket.actualDurationMs,
            totalDomElements: mdDomElements + diffDomElements
        };
    } finally {
        await act(async () => mdRoot.unmount());
        await act(async () => diffRoot.unmount());
        mdContainer.remove();
        diffContainer.remove();
        restoreShims();
    }
}

/* Workload 5: Composer Typing in a Long Thread (50 keystrokes while 150-turn thread is mounted). */
async function measureComposerTyping(sharedShiki: Highlighter, fixture: LongThreadFixture) {
    forgetParsedMarkdown();
    writeDraft(CHAT_ID, EMPTY_DRAFT);
    const host = await createColdCodeHost(sharedShiki);
    const scope = createScope();
    const info = createThreadInfo(null, fixture.turns);
    const derived = deriveTimelineRows(fixture.items, {
        expandedGroups: EMPTY_SET,
        expandedTurns: EMPTY_SET,
        expandedSubagents: EMPTY_SET,
        activeTurnId: null
    });
    const rowKinds = derived.map((row) => row.kind);
    const clock = new ManualClock();
    const restoreShims = installLayoutShims(
        makeLayoutForRows(() => rowKinds, 96),
        clock
    );
    const container = createContainer();
    const root = createRoot(container);
    const composerProfiler = createProfilerBucket();
    const promptText = 'Please refactor the timeline scroll anchoring fix.';

    try {
        useProvidersStore.getState().setProviders(SCOPE_ID, [BENCH_PROVIDER]);
        useChats.getState().reset(CHAT_KEY, info, fixture.items);

        const composerNode: ReactNode = createElement(
            Profiler,
            { id: 'composer-typing', onRender: composerProfiler.onRender },
            createElement(Composer, {
                chatId: CHAT_ID,
                info,
                focused: true,
                disabled: false,
                readOnly: false,
                providerFixed: false,
                onSend: () => undefined,
                onRetarget: async () => undefined
            })
        );

        await act(async () => {
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement('div', { className: 'chat-column' }, createElement(Timeline, { chatId: CHAT_ID, composer: composerNode }))
                    )
                )
            );
        });

        const contentDom = container.querySelector('.cm-content') as HTMLElement | null;
        const editorView: EditorView | null = contentDom === null ? null : CodeMirrorView.findFromDOM(contentDom);

        if (editorView === null) {
            throw new Error('Composer typing benchmark could not locate mounted CodeMirror EditorView.');
        }

        const tracker = createRenderTracker(container);
        tracker.snapshot();
        composerProfiler.reset();

        const keystrokeTimes: number[] = [];
        const allRenderedFibers: Fiber[] = [];
        const typingStart = performance.now();

        for (const char of promptText) {
            const stepStart = performance.now();

            await act(async () => {
                editorView.dispatch(editorView.state.replaceSelection(char), { userEvent: 'input.type' });
                clock.step(16);
            });

            keystrokeTimes.push(performance.now() - stepStart);
            allRenderedFibers.push(...tracker.rendered());
        }

        const totalWallMs = performance.now() - typingStart;
        const typedText = editorView.state.doc.toString();

        if (typedText !== promptText) {
            throw new Error(`Composer typing mismatch: expected ${promptText.length} chars, got ${typedText.length}.`);
        }

        const fiberCounts = countFibersByName(allRenderedFibers);
        const timelineRerenders = fiberCounts.Timeline ?? 0;
        const threadRowRerenders = fiberCounts.ThreadRow ?? 0;

        return {
            keystrokes: promptText.length,
            totalWallMs,
            keystrokeP50Ms: percentile(keystrokeTimes, 0.5),
            keystrokeP95Ms: percentile(keystrokeTimes, 0.95),
            keystrokeMeanMs: mean(keystrokeTimes),
            composerProfilerCommits: composerProfiler.bucket.commits,
            composerProfilerActualDurationMs: composerProfiler.bucket.actualDurationMs,
            composerProfilerBaseDurationMs: composerProfiler.bucket.baseDurationMs,
            fiberCommits: {
                total: allRenderedFibers.length,
                composer: fiberCounts.Composer ?? 0,
                composerInput: fiberCounts.ComposerInput ?? 0,
                timeline: timelineRerenders,
                threadRow: threadRowRerenders,
                assistantRow: fiberCounts.AssistantRow ?? 0,
                userRow: fiberCounts.UserRow ?? 0,
                scrubber: fiberCounts.Scrubber ?? 0
            },
            timelineRerendered: timelineRerenders > 0 || threadRowRerenders > 0
        };
    } finally {
        await act(async () => root.unmount());
        container.remove();
        writeDraft(CHAT_ID, EMPTY_DRAFT);
        useChats.getState().forget(CHAT_KEY);
        useProvidersStore.getState().forget(SCOPE_ID);
        restoreShims();
    }
}

async function runSeries<T>(warmup: number, runs: number, fn: () => Promise<T>): Promise<T[]> {
    for (let i = 0; i < warmup; i++) {
        await fn();
    }

    const results: T[] = [];

    for (let i = 0; i < runs; i++) {
        results.push(await fn());
    }

    return results;
}

function summarizeTable(report: BenchmarkReport): string {
    const rows: Array<[string, string, string, string, string]> = [
        ['Workload', 'Wall (ms)', 'Profiler (ms / commits)', 'Hot JS (ms)', 'DOM / Isolation'],
        [
            '1. Long Thread Mount',
            `${report.workloads.longThreadMount.wallMs}`,
            `${report.workloads.longThreadMount.profilerActualDurationMs} / ${report.workloads.longThreadMount.profilerCommits}`,
            `derive ${report.workloads.longThreadMount.hotJs.deriveTimelineRowsMs} | keep ${report.workloads.longThreadMount.hotJs.keepUnchangedRowsMs}`,
            `${report.workloads.longThreadMount.domElements} els (${report.workloads.longThreadMount.mountedRows}/${report.workloads.longThreadMount.derivedRows} rows)`
        ],
        [
            '2. Stream Burst (100d)',
            `${report.workloads.streamingTokenBurst.totalWallMs} (p50 ${report.workloads.streamingTokenBurst.deltaP50Ms} / p95 ${report.workloads.streamingTokenBurst.deltaP95Ms})`,
            `${report.workloads.streamingTokenBurst.profilerActualDurationMs} / ${report.workloads.streamingTokenBurst.profilerCommits}`,
            `split ${report.workloads.streamingTokenBurst.hotJs.splitMarkdownBlocksTotalMs} | md ${report.workloads.streamingTokenBurst.hotJs.parseMarkdownTailTotalMs}`,
            `row=${report.workloads.streamingTokenBurst.fiberCommits.assistantRow} nonTail=${report.workloads.streamingTokenBurst.fiberCommits.nonTailRow}`
        ],
        [
            '3. Tool Burst (60u)',
            `${report.workloads.toolCallStreamingBurst.totalWallMs} (p50 ${report.workloads.toolCallStreamingBurst.updateP50Ms} / p95 ${report.workloads.toolCallStreamingBurst.updateP95Ms})`,
            `${report.workloads.toolCallStreamingBurst.profilerActualDurationMs} / ${report.workloads.toolCallStreamingBurst.profilerCommits}`,
            `derive ${report.workloads.toolCallStreamingBurst.hotJs.deriveTimelineRowsTotalMs} | keep ${report.workloads.toolCallStreamingBurst.hotJs.keepUnchangedRowsTotalMs}`,
            `rows=${report.workloads.toolCallStreamingBurst.fiberCommits.threadRow} live=${report.workloads.toolCallStreamingBurst.fiberCommits.workLiveRow} nonTail=${report.workloads.toolCallStreamingBurst.fiberCommits.nonTailRow}`
        ],
        [
            '4a. Heavy Markdown 15KB',
            `${report.workloads.heavyMarkdownAndDiff.markdown.wallMs}`,
            `${report.workloads.heavyMarkdownAndDiff.markdown.profilerActualDurationMs} / ${report.workloads.heavyMarkdownAndDiff.markdown.profilerCommits}`,
            `split ${report.workloads.heavyMarkdownAndDiff.markdown.hotJs.splitMarkdownBlocksMs} | md ${report.workloads.heavyMarkdownAndDiff.markdown.hotJs.parseMarkdownMs}`,
            `${report.workloads.heavyMarkdownAndDiff.markdown.domElements} els (${report.workloads.heavyMarkdownAndDiff.markdown.codeBlocks} fences)`
        ],
        [
            '4b. UnifiedDiff 400L',
            `${report.workloads.heavyMarkdownAndDiff.unifiedDiff.wallMs}`,
            `${report.workloads.heavyMarkdownAndDiff.unifiedDiff.profilerActualDurationMs} / ${report.workloads.heavyMarkdownAndDiff.unifiedDiff.profilerCommits}`,
            `diffDoc ${report.workloads.heavyMarkdownAndDiff.unifiedDiff.hotJs.parsePatchAndDiffDocMs}`,
            `${report.workloads.heavyMarkdownAndDiff.unifiedDiff.domElements} els (${report.workloads.heavyMarkdownAndDiff.unifiedDiff.diffLines} lines)`
        ],
        [
            '5. Composer Typing 50k',
            `${report.workloads.composerTyping.totalWallMs} (p50 ${report.workloads.composerTyping.keystrokeP50Ms} / p95 ${report.workloads.composerTyping.keystrokeP95Ms})`,
            `${report.workloads.composerTyping.composerProfilerActualDurationMs} / ${report.workloads.composerTyping.composerProfilerCommits}`,
            '-',
            `timeline=${report.workloads.composerTyping.fiberCommits.timeline} rows=${report.workloads.composerTyping.fiberCommits.threadRow} (${report.workloads.composerTyping.timelineRerendered ? 'LEAK' : 'isolated'})`
        ]
    ];

    const widths = [0, 1, 2, 3, 4].map((col) => Math.max(...rows.map((row) => row[col]!.length)));

    const formatRow = (row: readonly string[]): string => row.map((cell, col) => cell.padEnd(widths[col]!)).join('  |  ');

    const separator = widths.map((width) => '-'.repeat(width)).join('--+--');

    return [formatRow(rows[0]!), separator, ...rows.slice(1).map(formatRow)].join('\n');
}

const config = parseArgs(Bun.argv.slice(2));
const fixture = buildLongThread(150);
const streamFixture = buildStreamingDeltas(100);
const heavyMarkdown = buildHeavyMarkdown();
const diffFixture = buildUnifiedDiff400();

const sharedShiki = (await createHighlighter({
    themes: [SHIKI_THEME],
    langs: [...SHIKI_LANGS]
})) as Highlighter;

// Keep stdout strictly reserved for the final JSON report if a dependency logs DOM lifecycle events.
const originalConsoleLog = console.log;
console.log = () => undefined;

let mountSamples: Awaited<ReturnType<typeof measureLongThreadMount>>[];
let streamSamples: Awaited<ReturnType<typeof measureStreamingTokenBurst>>[];
let toolSamples: Awaited<ReturnType<typeof measureToolCallStreamingBurst>>[];
let heavySamples: Awaited<ReturnType<typeof measureHeavyMarkdownAndDiff>>[];
let typingSamples: Awaited<ReturnType<typeof measureComposerTyping>>[];

try {
    mountSamples = await runSeries(config.warmup, config.runs, () => measureLongThreadMount(sharedShiki, fixture));
    streamSamples = await runSeries(config.warmup, config.runs, () => measureStreamingTokenBurst(sharedShiki, fixture, streamFixture));
    toolSamples = await runSeries(config.warmup, config.runs, () => measureToolCallStreamingBurst(sharedShiki, fixture));
    heavySamples = await runSeries(config.warmup, config.runs, () => measureHeavyMarkdownAndDiff(sharedShiki, heavyMarkdown, diffFixture));
    typingSamples = await runSeries(config.warmup, config.runs, () => measureComposerTyping(sharedShiki, fixture));
} finally {
    console.log = originalConsoleLog;
    sharedShiki.dispose();
}

const report = {
    runtime: {
        bun: Bun.version,
        platform: process.platform,
        arch: process.arch
    },
    config,
    workloads: {
        longThreadMount: {
            turns: mountSamples[0]!.turns,
            items: mountSamples[0]!.items,
            derivedRows: mountSamples[0]!.derivedRows,
            wallMs: round(median(mountSamples.map((sample) => sample.wallMs))),
            wallMinMs: round(Math.min(...mountSamples.map((sample) => sample.wallMs))),
            wallMaxMs: round(Math.max(...mountSamples.map((sample) => sample.wallMs))),
            profilerCommits: Math.round(median(mountSamples.map((sample) => sample.profilerCommits))),
            profilerActualDurationMs: round(median(mountSamples.map((sample) => sample.profilerActualDurationMs))),
            profilerBaseDurationMs: round(median(mountSamples.map((sample) => sample.profilerBaseDurationMs))),
            domElements: mountSamples[0]!.domElements,
            mountedRows: mountSamples[0]!.mountedRows,
            hotJs: {
                deriveTimelineRowsMs: round(median(mountSamples.map((sample) => sample.deriveTimelineRowsMs))),
                keepUnchangedRowsMs: round(median(mountSamples.map((sample) => sample.keepUnchangedRowsMs)))
            }
        },
        streamingTokenBurst: {
            deltas: streamSamples[0]!.deltas,
            totalChars: streamSamples[0]!.totalChars,
            revealedChars: streamSamples[0]!.revealedChars,
            totalWallMs: round(median(streamSamples.map((sample) => sample.totalWallMs))),
            deltaP50Ms: round(median(streamSamples.map((sample) => sample.deltaP50Ms))),
            deltaP95Ms: round(median(streamSamples.map((sample) => sample.deltaP95Ms))),
            deltaMeanMs: round(median(streamSamples.map((sample) => sample.deltaMeanMs))),
            profilerCommits: Math.round(median(streamSamples.map((sample) => sample.profilerCommits))),
            profilerActualDurationMs: round(median(streamSamples.map((sample) => sample.profilerActualDurationMs))),
            profilerBaseDurationMs: round(median(streamSamples.map((sample) => sample.profilerBaseDurationMs))),
            fiberCommits: {
                total: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.total))),
                timeline: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.timeline))),
                threadRow: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.threadRow))),
                assistantRow: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.assistantRow))),
                replyMarkdown: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.replyMarkdown))),
                replyBlock: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.replyBlock))),
                replyFence: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.replyFence))),
                codeBlock: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.codeBlock))),
                nonTailRow: Math.round(median(streamSamples.map((sample) => sample.fiberCommits.nonTailRow)))
            },
            hotJs: {
                applyEventTotalMs: round(median(streamSamples.map((sample) => sample.hotJs.applyEventTotalMs))),
                deriveTimelineRowsOnceMs: round(median(streamSamples.map((sample) => sample.hotJs.deriveTimelineRowsOnceMs))),
                splitMarkdownBlocksTotalMs: round(median(streamSamples.map((sample) => sample.hotJs.splitMarkdownBlocksTotalMs))),
                parseMarkdownTailTotalMs: round(median(streamSamples.map((sample) => sample.hotJs.parseMarkdownTailTotalMs)))
            }
        },
        toolCallStreamingBurst: {
            updates: toolSamples[0]!.updates,
            structuralUpdates: toolSamples[0]!.structuralUpdates,
            outputDeltas: toolSamples[0]!.outputDeltas,
            totalWallMs: round(median(toolSamples.map((sample) => sample.totalWallMs))),
            updateP50Ms: round(median(toolSamples.map((sample) => sample.updateP50Ms))),
            updateP95Ms: round(median(toolSamples.map((sample) => sample.updateP95Ms))),
            updateMeanMs: round(median(toolSamples.map((sample) => sample.updateMeanMs))),
            profilerCommits: Math.round(median(toolSamples.map((sample) => sample.profilerCommits))),
            profilerActualDurationMs: round(median(toolSamples.map((sample) => sample.profilerActualDurationMs))),
            profilerBaseDurationMs: round(median(toolSamples.map((sample) => sample.profilerBaseDurationMs))),
            fiberCommits: {
                total: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.total))),
                timeline: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.timeline))),
                threadRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.threadRow))),
                workGroupRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.workGroupRow))),
                workLiveRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.workLiveRow))),
                workRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.workRow))),
                workingRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.workingRow))),
                ansiOutput: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.ansiOutput))),
                nonTailRow: Math.round(median(toolSamples.map((sample) => sample.fiberCommits.nonTailRow)))
            },
            hotJs: {
                deriveTimelineRowsTotalMs: round(median(toolSamples.map((sample) => sample.hotJs.deriveTimelineRowsTotalMs))),
                keepUnchangedRowsTotalMs: round(median(toolSamples.map((sample) => sample.hotJs.keepUnchangedRowsTotalMs)))
            }
        },
        heavyMarkdownAndDiff: {
            markdown: {
                bytes: heavySamples[0]!.markdown.bytes,
                codeBlocks: heavySamples[0]!.markdown.codeBlocks,
                wallMs: round(median(heavySamples.map((sample) => sample.markdown.wallMs))),
                profilerCommits: Math.round(median(heavySamples.map((sample) => sample.markdown.profilerCommits))),
                profilerActualDurationMs: round(median(heavySamples.map((sample) => sample.markdown.profilerActualDurationMs))),
                profilerBaseDurationMs: round(median(heavySamples.map((sample) => sample.markdown.profilerBaseDurationMs))),
                domElements: heavySamples[0]!.markdown.domElements,
                hotJs: {
                    splitMarkdownBlocksMs: round(median(heavySamples.map((sample) => sample.markdown.hotJs.splitMarkdownBlocksMs))),
                    parseMarkdownMs: round(median(heavySamples.map((sample) => sample.markdown.hotJs.parseMarkdownMs)))
                }
            },
            unifiedDiff: {
                diffLines: heavySamples[0]!.unifiedDiff.diffLines,
                wallMs: round(median(heavySamples.map((sample) => sample.unifiedDiff.wallMs))),
                profilerCommits: Math.round(median(heavySamples.map((sample) => sample.unifiedDiff.profilerCommits))),
                profilerActualDurationMs: round(median(heavySamples.map((sample) => sample.unifiedDiff.profilerActualDurationMs))),
                profilerBaseDurationMs: round(median(heavySamples.map((sample) => sample.unifiedDiff.profilerBaseDurationMs))),
                domElements: heavySamples[0]!.unifiedDiff.domElements,
                hotJs: {
                    parsePatchAndDiffDocMs: round(median(heavySamples.map((sample) => sample.unifiedDiff.hotJs.parsePatchAndDiffDocMs)))
                }
            },
            totalWallMs: round(median(heavySamples.map((sample) => sample.totalWallMs))),
            totalActualDurationMs: round(median(heavySamples.map((sample) => sample.totalActualDurationMs))),
            totalDomElements: heavySamples[0]!.totalDomElements
        },
        composerTyping: {
            keystrokes: typingSamples[0]!.keystrokes,
            totalWallMs: round(median(typingSamples.map((sample) => sample.totalWallMs))),
            keystrokeP50Ms: round(median(typingSamples.map((sample) => sample.keystrokeP50Ms))),
            keystrokeP95Ms: round(median(typingSamples.map((sample) => sample.keystrokeP95Ms))),
            keystrokeMeanMs: round(median(typingSamples.map((sample) => sample.keystrokeMeanMs))),
            composerProfilerCommits: Math.round(median(typingSamples.map((sample) => sample.composerProfilerCommits))),
            composerProfilerActualDurationMs: round(median(typingSamples.map((sample) => sample.composerProfilerActualDurationMs))),
            composerProfilerBaseDurationMs: round(median(typingSamples.map((sample) => sample.composerProfilerBaseDurationMs))),
            fiberCommits: {
                total: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.total))),
                composer: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.composer))),
                composerInput: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.composerInput))),
                timeline: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.timeline))),
                threadRow: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.threadRow))),
                assistantRow: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.assistantRow))),
                userRow: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.userRow))),
                scrubber: Math.round(median(typingSamples.map((sample) => sample.fiberCommits.scrubber)))
            },
            timelineRerendered: typingSamples.some((sample) => sample.timelineRerendered)
        }
    }
};

type BenchmarkReport = typeof report;

process.stderr.write(`\n${summarizeTable(report)}\n\n`);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
