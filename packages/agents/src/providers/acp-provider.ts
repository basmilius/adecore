import type { AgentKind, ProviderCapabilities, ProviderInstall } from '@adecore/agent-contracts';
import { createAcpBackend, DEFAULT_ACP_CLIENT, type AcpAgentSpec, type AcpUsageReport } from '../backends/acp-backend.ts';
import type { AcpPrintMode } from '../backends/acp-print-mode.ts';
import { createAcpPrintBackend, printsOn } from '../backends/acp-print.ts';
import type { AcpAuthMethod, AcpSessionInfo } from '../backends/acp-protocol.ts';
import { forkAcpSession } from '../backends/acp-sessions.ts';
import { terminalSignIn } from '../backends/acp-sign-in.ts';
import type { SpawnChatProcess } from '../chat-process.ts';
import { askAcpAccount } from './accounts/acp-account.ts';
import type { AccountReading } from './accounts/status.ts';
import { AcpAgentState, type AcpCatalogStore } from './acp-agent-state.ts';
import { writeAcpUsage } from './acp-usage-log.ts';
import type { ModelCatalog } from './catalog.ts';
import { detectCli, type CliDetection } from './detect.ts';
import type { ChatProvider, LaunchDecorator, ProviderHome, ProviderTerminal } from './provider.ts';

/*
 * What every ACP agent can do through this backend, before what it shows of itself. A file change comes as the text
 * before and after; a message names its mentions and attachments by path, and carries the files themselves where the agent takes them.
 */
export const ACP_CAPABILITIES: ProviderCapabilities = {
    chat: true,
    terminal: false,
    hooks: false,
    streamsToolOutput: false,
    diffs: 'before-after',
    attachments: true,
    mentions: true,
    denyReason: false,
    allowAlways: true,
    asyncQuestions: false,
    compaction: 'none',
    reportsCost: false,
    reportsContextWindow: false,
    reportsThinking: true,
    slashCommands: true
};

/* One ACP agent as a host offers it: the backend's spec, plus what makes it a provider. */
export interface AcpProviderSpec extends AcpAgentSpec {
    kind: AgentKind;
    // The executable, and the arguments that start it as an ACP agent on its stdio.
    command: string;
    args?: readonly string[];
    catalog: ModelCatalog;
    // Over `ACP_CAPABILITIES` and what the agent showed it can do, for what the host knows better.
    capabilities?: Partial<ProviderCapabilities>;
    // True for a host that forks a chat of the agent: through `sessions.fork` where the agent copies a session, else by
    // handing the new chat the conversation as text. It shows as `capabilities.fork`.
    forks?: boolean;
    // What a terminal runs to continue one of its sessions; empty where it has none.
    resumeCommand?: string;
    home?: ProviderHome;
    install?: ProviderInstall;
    ignoresProjectConfig?: boolean;
    // The CLI a terminal and a single prompt start, where `command` is a chat server of its own.
    executable?: string;
    terminal?: ProviderTerminal;
    // The host's additions to every launch, such as its MCP server.
    launch?: LaunchDecorator;
    oneShotArgs?(prompt: string): string[];
    oneShotApart?: boolean;
    oneShotEnv?: Readonly<Record<string, string>>;
    oneShotStdinArgs?: readonly string[];
    leanOneShotArgs?(args: readonly string[], model: string): string[];
    // The agent's print mode (`-p`), for a turn with a JSON Schema on an agent that takes none over ACP. Such a turn runs
    // in the print mode, in the same session; every other turn stays on the ACP process.
    print?: AcpPrintMode;
    // Absent leaves the agent to chats only.
    firstPromptArgs?(prompt: string): string[];
    // Absent asks the executable for `--version`.
    detect?(command: string, env: Record<string, string | undefined>): Promise<CliDetection>;
    enabled?(): boolean;
    // Absent or true asks the agent over ACP whether an account is signed in; false leaves that to the host.
    accountProbe?: boolean;
    // Absent or true lets the models a session reports replace the catalog's; false keeps the catalog as the host built it.
    adoptModels?: boolean;
    // The folder the usage of every turn the agent reports is logged to, for a usage root of the agent's kind; absent logs nothing.
    usageLog?: string;
    // Keeps the models the agent reported across a restart of the host; absent starts from `catalog` every time.
    catalogStore?: AcpCatalogStore;
    // The clock that dates the models a session reports, for `refreshModels`; absent is the system's.
    now?: () => number;
    // The platform whose shell runs the sign-in line the agent names; absent is this process's.
    platform?: NodeJS.Platform;
}

/* Agents whose own usage files the scanner reads; a log of their turns would count every one twice. */
const OWN_USAGE_FILES: ReadonlySet<AgentKind> = new Set(['grok']);

export function createAcpProvider(spec: AcpProviderSpec): ChatProvider {
    const { print } = spec;
    const makeBackend = print === undefined ? createAcpBackend : (agent: AcpAgentSpec) => createAcpPrintBackend(agent, print);

    const state = new AcpAgentState({
        catalog: spec.catalog,
        adoptModels: spec.adoptModels !== false,
        store: spec.catalogStore ?? null,
        ...(print === undefined ? {} : { prints: (version) => printsOn(print, version) }),
        base: ACP_CAPABILITIES,
        overrides: { ...spec.capabilities, ...(spec.forks === true ? { fork: true } : {}) },
        signIn: (methods) =>
            terminalSignIn(
                {
                    command: [spec.command, ...(spec.args ?? [])],
                    ...(spec.env ? { env: spec.env } : {}),
                    windows: (spec.platform ?? process.platform) === 'win32'
                },
                methods
            ),
        now: spec.now ?? Date.now
    });

    const onAuth = (methods: AcpAuthMethod[]): void => {
        state.authListed(methods);
        spec.onAuth?.(methods);
    };

    const onSession = (info: AcpSessionInfo): void => {
        state.session(info);
        spec.onSession?.(info);
    };

    const onCommands = (commands: string[]): void => {
        state.commandsListed(commands);
        spec.onCommands?.(commands);
    };

    const onOutputSchemas = (takes: boolean, version: string | null): void => {
        state.outputSchemasTold(takes, version);
        spec.onOutputSchemas?.(takes, version);
    };

    const probe = (command: readonly string[], env: Record<string, string | undefined>, spawn?: SpawnChatProcess): Promise<AccountReading> =>
        askAcpAccount({
            name: spec.name,
            command,
            env: { ...env, ...spec.env },
            ...(spec.client ? { client: spec.client } : {}),
            ...(spawn ? { spawn } : {}),
            ...(spec.outputSchemas ? { outputSchemas: spec.outputSchemas } : {}),
            onSession,
            onAuth,
            onOutputSchemas,
            onCommands
        });

    const usageLog = spec.usageLog === undefined || OWN_USAGE_FILES.has(spec.kind) ? null : spec.usageLog;

    const onUsage =
        usageLog === null
            ? spec.onUsage
            : (report: AcpUsageReport): void => {
                  writeAcpUsage(usageLog, report, Date.now());
                  spec.onUsage?.(report);
              };

    return {
        kind: spec.kind,
        name: spec.name,
        catalog: spec.catalog,
        capabilities: state.capabilities,
        structuredOutputKnown: () => state.takesOutputSchemas,
        onChange: (listener) => state.onChange(listener),
        command: [spec.command, ...(spec.args ?? [])],
        resumeCommand: spec.resumeCommand ?? '',
        ...(spec.ignoresProjectConfig === undefined ? {} : { ignoresProjectConfig: spec.ignoresProjectConfig }),
        ...(spec.home ? { home: spec.home } : {}),
        ...(spec.install ? { install: spec.install } : {}),
        ...(spec.executable === undefined ? {} : { executable: spec.executable }),
        ...(spec.terminal === undefined ? {} : { terminal: spec.terminal }),
        ...(spec.launch === undefined ? {} : { launch: spec.launch }),
        ...(spec.oneShotArgs ? { oneShotArgs: spec.oneShotArgs } : {}),
        ...(spec.oneShotApart === true ? { oneShotApart: true } : {}),
        ...(spec.oneShotEnv ? { oneShotEnv: spec.oneShotEnv } : {}),
        ...(spec.oneShotStdinArgs ? { oneShotStdinArgs: spec.oneShotStdinArgs } : {}),
        ...(spec.leanOneShotArgs ? { leanOneShotArgs: spec.leanOneShotArgs } : {}),
        ...(spec.enabled ? { enabled: spec.enabled } : {}),
        firstPromptArgs:
            spec.firstPromptArgs ??
            (() => {
                throw new Error(`${spec.name} is only available as a chat.`);
            }),
        detect: spec.detect ?? ((command, env) => detectCli(command, env)),
        sessions: {
            fork: (process, fork) => {
                const client = spec.client ?? DEFAULT_ACP_CLIENT;

                return forkAcpSession(
                    { ...process, env: { ...process.env, ...spec.env } },
                    { name: spec.name, client: { name: client.name, title: client.title ?? client.name, version: client.version } },
                    fork
                );
            }
        },
        ...(spec.accountProbe === false ? {} : { askAccount: (command, env) => probe(command, env) }),
        // A CLI with a login command of its own keeps it; the agent's own sign-in is for one the host knows none for.
        ...(spec.home?.loginCommand === undefined ? { signInCommand: () => state.signIn() } : {}),
        // The account check's session tells the models too; a signed-out agent opens none and leaves them as they were.
        ...(spec.accountProbe === false || spec.adoptModels === false
            ? {}
            : {
                  refreshModels: async (command, env, refresh) => {
                      if (state.checkedWithin(refresh.maxAgeMs)) {
                          return false;
                      }

                      await probe(command, env, refresh.spawn);

                      return true;
                  }
              }),
        createBackend: makeBackend({
            ...spec,
            onSession,
            onAuth,
            onCommands,
            onModelEffort: (model, level) => {
                state.modelEffort(model, level);
                spec.onModelEffort?.(model, level);
            },
            onOutputSchemas,
            onContextReport: () => {
                state.contextReported();
                spec.onContextReport?.();
            },
            ...(onUsage === undefined ? {} : { onUsage })
        })
    };
}
