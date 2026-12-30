import type { AgentKind, UsageProvider } from '@adecore/agent-contracts';
import type { ClaudeBackendOptions } from '../backends/claude-backend.ts';
import { DEFAULT_CODEX_CLIENT, type CodexClientInfo } from '../backends/codex-transport.ts';
import type { SpawnChatProcess } from '../chat-process.ts';
import { AttachmentStore } from '../chat/attachment-store.ts';
import { BookmarkStore } from '../chat/bookmark-store.ts';
import { ChatCore, type ChatCoreOptions } from '../chat/chat-core.ts';
import { ChatStore } from '../chat/chat-store.ts';
import { suggestChatTitle } from '../chat/chat-title.ts';
import { ClaudeTitleReader } from '../chat/claude-title.ts';
import { VisualStore } from '../chat/visual-store.ts';
import type { AgentEvent } from '../events.ts';
import { defaultFolder } from '../providers/accounts/accounts.ts';
import { definedEnv } from '../providers/accounts/launch.ts';
import { ProviderAccountsService } from '../providers/accounts/service.ts';
import type { AccountsHost } from '../providers/accounts/variables.ts';
import { createClaudeProvider } from '../providers/claude-provider.ts';
import { createCodexProvider } from '../providers/codex-provider.ts';
import type { CodexRules } from '../providers/codex-rules.ts';
import { ProviderRegistry, type ProviderRegistryOptions } from '../providers/registry.ts';
import { chatSessionAccounts, limitAccountsOf, usageAccountsOf, usageRootsOf } from '../usage/accounts.ts';
import { limitsFileIn, UsageMonitor } from '../usage/limits/monitor.ts';
import { UsageService } from '../usage/usage-service.ts';
import { cliEnvironment, type CliEnvironmentPolicy } from './environment.ts';
import { accountHandlers, chatHandlers, usageHandlers, type AgentHandlers } from './handlers.ts';

export interface AgentWiringOptions<Core extends ChatCore = ChatCore> {
    // Where the chats, their attachments, bookmarks and visuals, the accounts and the usage history are kept.
    dataDir: string;
    // The environment the CLIs start in; absent, this process's own through `cliEnvironment`.
    env?: Record<string, string | undefined>;
    environmentPolicy?: CliEnvironmentPolicy;
    // What every agent is told once, at the start of its process.
    systemNote?: string;
    // How the host names itself to every Codex app-server it opens; absent, as "Agents".
    client?: CodexClientInfo;
    accountsHost?: AccountsHost;
    claude?: ClaudeBackendOptions;
    // The commands Codex runs outside its sandbox without asking, such as the host's context CLI; written in its home and every account's.
    codexRules?: CodexRules;
    // The core of an app that extends `ChatCore`, made from what a plain core would get; absent, a plain core.
    core?: (options: ChatCoreOptions) => Core;
    // A test runs fake CLIs: the commands to start and how.
    command?: string[];
    codexCommand?: string[];
    spawn?: SpawnChatProcess;
    detect?: ProviderRegistryOptions['detect'];
}

export interface AgentWiring<Core extends ChatCore = ChatCore> {
    providers: ProviderRegistry;
    accounts: ProviderAccountsService;
    limits: UsageMonitor;
    usage: UsageService;
    chats: Core;
    handlers: AgentHandlers;
    /* Sends one client its chat, account and usage events until the returned function lets go of it. */
    connect(clientId: string, send: (event: AgentEvent) => void): () => void;
    /* Checks who is signed in and reads what is left of each plan on their own clocks, until `stop`. */
    start(): void;
    /* Stops the clocks, writes every thread and ends every CLI; settles once they exited. */
    stop(): Promise<void>;
}

/*
 * The chats of a host with the providers, accounts and usage around them, and the handlers of
 * every agent request. `AgentHost` serves them over a port; an app that answers requests on a wire
 * of its own takes the handlers and `connect` from here. The accounts are read with
 * `accounts.load()` before the first request.
 */
export function wireAgents<Core extends ChatCore = ChatCore>(options: AgentWiringOptions<Core>): AgentWiring<Core> {
    const env = options.env === undefined || options.environmentPolicy !== undefined ? cliEnvironment(options.env, options.environmentPolicy) : options.env;
    const providers = new ProviderRegistry({
        providers: [
            createClaudeProvider({ ...options.claude, ...(options.command ? { command: options.command } : {}) }),
            createCodexProvider({
                client: options.client ?? DEFAULT_CODEX_CLIENT,
                ...(options.codexCommand ? { command: options.codexCommand } : {}),
                ...(options.codexRules ? { rules: options.codexRules } : {})
            })
        ],
        env,
        detect: options.detect
    });

    const accounts = new ProviderAccountsService({
        home: options.dataDir,
        providers,
        env,
        ...(options.accountsHost ? { host: options.accountsHost } : {})
    });

    for (const kind of providers.kinds()) {
        const provider = providers.get(kind);

        if (provider.prepareHome !== undefined && provider.home !== undefined) {
            void provider.prepareHome(defaultFolder(provider, env));
        }
    }

    const nameOf = (kind: AgentKind | UsageProvider): string => providers.get(kind).name;

    const limits = new UsageMonitor({ providers, accounts: limitAccountsOf(accounts, nameOf, env), file: limitsFileIn(options.dataDir) });
    accounts.listen(() => limits.accountsChanged());
    const attachments = new AttachmentStore(options.dataDir);
    // Only without `core`, where `Core` is `ChatCore` itself.
    const core = options.core ?? ((coreOptions: ChatCoreOptions) => new ChatCore(coreOptions) as Core);

    const chats = core({
        providers,
        store: new ChatStore(options.dataDir, { attachments }),
        attachments,
        bookmarks: new BookmarkStore(options.dataDir),
        visuals: new VisualStore(options.dataDir, attachments),
        env,
        ...(options.systemNote === undefined ? {} : { instructions: options.systemNote }),
        ...(options.spawn ? { spawn: options.spawn } : {}),
        accounts,
        onLimits: (update) => limits.applyLive(update),
        claudeTitles: new ClaudeTitleReader(),
        nameChat: (kind, input) => suggestChatTitle(providers, kind, input, definedEnv(env))
    });

    // The releases of the last connection of each client, since one that connected again keeps what it attached since.
    const connections = new Map<string, Array<() => void>>();

    const usage = new UsageService({
        home: options.dataDir,
        knownProjects: () => Promise.resolve([]),
        roots: () => usageRootsOf(accounts),
        sessionAccounts: () => chatSessionAccounts(chats.list()),
        accounts: () => usageAccountsOf(accounts, nameOf)
    });

    return {
        providers,
        accounts,
        limits,
        usage,
        chats,
        handlers: {
            ...chatHandlers(chats, providers),
            ...accountHandlers(accounts),
            ...usageHandlers(usage, limits)
        },
        connect: (clientId, send) => {
            const releases = [
                chats.subscribe(clientId, send),
                accounts.subscribe(clientId, send),
                usage.subscribe(clientId, send),
                limits.subscribe(clientId, send)
            ];

            connections.set(clientId, releases);

            return () => {
                for (const release of releases) {
                    release();
                }

                if (connections.get(clientId) === releases) {
                    connections.delete(clientId);
                    chats.detachAll(clientId);
                }
            };
        },
        start: () => {
            limits.start();
            accounts.start();
        },
        stop: async () => {
            // The limits are saved first, and a request that is still running must not load a chat meanwhile.
            chats.stopLoading();

            try {
                usage.stop();
                await limits.stop();
                accounts.stop();
            } finally {
                await chats.shutdown();
            }
        }
    };
}
