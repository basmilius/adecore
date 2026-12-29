import type { ChatInfo } from '@adecore/agent-contracts';
import type { BackendEvent, BackendHost, BackendLaunch, ChatBackend, TurnInput } from '../backends/backend.ts';
import { CodexBackend } from '../backends/codex-backend.ts';
import { DEFAULT_CODEX_CLIENT } from '../backends/codex-transport.ts';
import type { ChatProvider } from '../providers/provider.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { claudeProvider, codexProvider } from '../testing/providers.ts';
import { EventLog } from '../testing/watch.ts';
import type { ChatCore } from './chat-core.ts';
import { ChatSession, type ChatSessionOptions } from './chat-session.ts';
import { ChatThread } from './thread.ts';

function info(patch: Partial<ChatInfo> = {}): ChatInfo {
    return {
        chatId: 'child',
        provider: 'claude',
        cwd: '/tmp',
        agentSessionId: null,
        model: null,
        selection: claudeProvider.catalog.normalize(undefined),
        runtimeMode: 'supervised',
        status: 'idle',
        running: false,
        activeTurnId: null,
        slashCommands: [],
        usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 0 },
        createdAt: 1,
        ...patch
    };
}

/* The thread of a chat whose CLI runs and has not said how large its context is. */
function probeThread(patch: Partial<ChatInfo> = {}): ChatThread {
    return new ChatThread(info({ running: true, usage: { contextTokens: 0, contextWindow: null, costUsd: 0, turns: 0 }, ...patch }));
}

// The fake backend does no I/O, so one event-loop turn drains its promise chains.
async function flush(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
}

/* `until(check)` settles once `check` holds, looked at after every event of the chats it observes and every `look`; no clock is involved. */
function chatWatch() {
    const log = new EventLog<void>();
    const look = (): void => queueMicrotask(() => log.push());

    const observe = (chats: ChatCore): void => {
        chats.observe(look);
    };

    return { observe, look, until: (check: () => boolean): Promise<void> => log.until(check) };
}

interface IdleProvidersOptions {
    provider?: ChatProvider;
    backend?: Partial<ChatBackend>;
    onLaunch?(launch: BackendLaunch, host: BackendHost): void;
}

/* A registry with one provider, whose backend does nothing, so a chat of it starts no CLI. */
function idleProviders({ provider = claudeProvider, backend, onLaunch }: IdleProvidersOptions = {}): ProviderRegistry {
    return new ProviderRegistry({
        detect: async () => ({ installed: true, version: 'test' }),
        providers: [
            {
                ...provider,
                createBackend: (launch, host) => {
                    onLaunch?.(launch, host);

                    return {
                        running: true,
                        pid: null,
                        start: async () => undefined,
                        sendTurn: () => undefined,
                        compact: () => undefined,
                        interrupt: () => undefined,
                        respondApproval: () => false,
                        respondQuestion: () => false,
                        stop: () => undefined,
                        dispose: async () => undefined,
                        ...backend
                    };
                }
            }
        ]
    });
}

function rig(options: Partial<ChatSessionOptions> = {}, blocked = false) {
    const start = Promise.withResolvers<void>();

    if (!blocked) {
        start.resolve();
    }

    let host: BackendHost;
    let launched: BackendLaunch | null = null;
    const sent: TurnInput[] = [];
    let stops = 0;

    const backend: ChatBackend = {
        running: true,
        pid: null,
        start: () => start.promise,
        sendTurn: (input) => {
            sent.push(input);
        },
        compact: () => undefined,
        interrupt: () => host.onEvent({ type: 'turn.done', state: 'aborted', costUsd: 0 }),
        respondApproval: () => false,
        respondQuestion: () => false,
        stop: () => {
            stops += 1;
        },
        dispose: async () => {
            stops += 1;
        }
    };

    const session = new ChatSession({
        info: info(),
        provider: {
            ...claudeProvider,
            createBackend: (launch, madeHost) => {
                launched = launch;
                host = madeHost;

                // A backend of its own per launch, as the session tells them apart, that still sees what a test replaces on `backend`.
                return Object.create(backend) as ChatBackend;
            }
        },
        env: () => ({}),
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined,
        ...options
    });

    return { session, sent, start, backend, stops: () => stops, launched: () => launched, event: (event: BackendEvent) => host.onEvent(event) };
}

/* A Codex chat on the real backend, whose app-server is whatever `spawn` starts; `version` is the CLI the backend takes it for. */
function codexSession(
    spawn: BackendLaunch['spawn'],
    version: string | null = null,
    extra: Partial<ChatInfo> = {},
    emit: () => void = () => undefined
): ChatSession {
    return new ChatSession({
        info: info({ provider: 'codex', selection: codexProvider.catalog.normalize(undefined), ...extra }),
        provider: {
            ...codexProvider,
            createBackend: (launch, host) => new CodexBackend({ ...launch, spawn }, host, { client: DEFAULT_CODEX_CLIENT, version })
        },
        env: () => ({}),
        emit,
        persist: () => undefined,
        persistSoon: () => undefined
    });
}

export { info, probeThread, flush, rig, chatWatch, idleProviders, codexSession };
