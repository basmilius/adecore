import type { ChatInfo } from '@adecore/agent-contracts';
import type { BackendEvent, BackendHost, BackendLaunch, ChatBackend, TurnInput } from '../backends/backend.ts';
import { claudeProvider } from '../testing/providers.ts';
import { ChatSession, type ChatSessionOptions } from './chat-session.ts';

function info(): ChatInfo {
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
        createdAt: 1
    };
}

// The fake backend does no I/O, so one event-loop turn drains its promise chains.
async function flush(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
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

export { info, flush, rig };
