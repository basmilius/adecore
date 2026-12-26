import { isAbsolute, join, resolve } from 'node:path';
import { ProviderAccountSchema, type AgentKind, type ProviderAccount, type ProviderAccountMap } from '@adecore/agent-contracts';
import { homeFolder } from '../../home-folder.ts';
import type { ChatProvider } from '../provider.ts';
import { DEFAULT_ACCOUNTS_HOST, variablesProblem, type AccountsHost, type ReservedVariables } from './variables.ts';

export type Env = Record<string, string | undefined>;

/*
 * The CLIs a host keeps accounts for, in catalog order, and the provider of any kind. An account of
 * a kind outside `kinds` is kept as it was written and never judged, for a host that offers it.
 */
export interface AccountProviders {
    kinds: readonly AgentKind[];
    get(kind: AgentKind): ChatProvider;
}

export function isOfferedKind(kind: string, kinds: readonly AgentKind[]): boolean {
    return kinds.includes(kind);
}

/* The default account of a CLI is the folder the CLI uses without being told, and its id is the CLI's kind. */
export function isDefaultAccount(id: string, account: Pick<ProviderAccount, 'kind'>): boolean {
    return id === account.kind;
}

export function expandHome(path: string, env: Env): string {
    const home = homeFolder(env);

    if (path === '~') {
        return resolve(home);
    }

    if (startsAtHome(path)) {
        return resolve(join(home, path.slice(2)));
    }

    return resolve(path);
}

function startsAtHome(path: string): boolean {
    return path.startsWith('~/') || (process.platform === 'win32' && path.startsWith('~\\'));
}

/* A folder the host can resolve the same way whatever folder it was started in. */
function isRootedPath(path: string): boolean {
    return path === '~' || startsAtHome(path) || isAbsolute(path);
}

/*
 * What is wrong with an account of a CLI this version knows, or null when nothing is. An account of
 * an unknown kind is never judged: it is kept the way it was written, for a version that knows it.
 */
export function accountProblem(
    id: string,
    account: ProviderAccount,
    provider: ChatProvider,
    env: Env,
    kinds: readonly AgentKind[],
    reserved: ReservedVariables = { host: DEFAULT_ACCOUNTS_HOST, folderVariables: [] }
): string | null {
    if (isOfferedKind(id, kinds) && id !== account.kind) {
        return `"${id}" is the id of the default ${id} account`;
    }

    const variables = variablesProblem(account.env ?? [], reserved);

    if (variables !== null) {
        return variables;
    }

    if (isDefaultAccount(id, account)) {
        return account.home !== undefined || account.shadowHome !== undefined ? 'The default account uses the folder of the CLI itself' : null;
    }

    if (provider.home === undefined) {
        return null;
    }

    if (account.home === undefined) {
        return 'An account needs a config folder';
    }

    if (!isRootedPath(account.home)) {
        return 'A config folder is an absolute path or starts with ~';
    }

    if (account.shadowHome === undefined) {
        return null;
    }

    if (provider.home.shadow !== true) {
        return `${provider.name} has no shadow home`;
    }

    if (!isRootedPath(account.shadowHome)) {
        return 'A shadow home is an absolute path or starts with ~';
    }

    if (expandHome(account.shadowHome, env) === expandHome(account.home, env)) {
        return 'The shadow home has to be another folder than the config folder';
    }

    return null;
}

/* The variables that point a CLI at its folder or keep its sign-in there, which no account may set by hand. */
export function folderVariablesOf(providers: AccountProviders): string[] {
    return providers.kinds.flatMap((kind) => {
        const home = providers.get(kind).home;

        return home === undefined ? [] : [home.env, ...Object.keys(home.apart?.variables({}) ?? {})];
    });
}

/* The map with a default account for every CLI the host offers, those first and in catalog order. */
export function withDefaults(accounts: ProviderAccountMap, kinds: readonly AgentKind[]): ProviderAccountMap {
    const complete: ProviderAccountMap = {};

    for (const kind of kinds) {
        complete[kind] = accounts[kind] ?? { kind };
    }

    for (const [id, account] of Object.entries(accounts)) {
        complete[id] ??= account;
    }

    return complete;
}

/* The folder the CLI itself falls back on, as the host's own environment sets it. A shell leaves `~` in a quoted variable, and the CLI expands it. */
export function cliFolder(provider: ChatProvider, env: Env): string {
    if (provider.home === undefined) {
        return '';
    }

    const folder = env[provider.home.env];

    // An empty variable is an unset one; resolved, it would be the folder the host runs in.
    if (folder === undefined || folder === '') {
        return join(homeFolder(env), provider.home.fallback);
    }

    // Only the `~` is the CLI's to expand; any other value is the folder exactly as the host was given it.
    return folder === '~' || startsAtHome(folder) ? expandHome(folder, env) : folder;
}

/* The folder of the default account: the CLI's own, unless the host keeps every account apart from it. */
export function defaultFolder(provider: ChatProvider, env: Env): string {
    return provider.home?.apart?.defaultFolder ?? cliFolder(provider, env);
}

/* The folder a CLI of this account is started with: for a Codex account with a shadow home, that one. */
export function accountFolder(id: string, account: ProviderAccount, provider: ChatProvider, env: Env): string {
    if (isDefaultAccount(id, account) || provider.home === undefined || account.home === undefined) {
        return defaultFolder(provider, env);
    }

    return expandHome(account.shadowHome ?? account.home, env);
}

/*
 * Where the account's conversations are written, which a shadow home shares with its `home`. Always resolved, since
 * two accounts share their conversations when these are equal.
 */
export function transcriptFolder(id: string, account: ProviderAccount, provider: ChatProvider, env: Env): string {
    if (provider.home === undefined) {
        return '';
    }

    if (isDefaultAccount(id, account) || account.home === undefined) {
        return resolve(defaultFolder(provider, env));
    }

    return expandHome(account.home, env);
}

/*
 * The environment of a CLI process of this account. The default account runs in the host's own, unless
 * the host keeps it apart. Any other gets its folder in the CLI's variable, and loses the variables that
 * would sign the CLI in over that folder's login: an inherited key would win, and only the bill would
 * tell. Never HOME, which moves where Claude Code looks in the keychain. The account's own variables come
 * next, so a key a person set there is the one that counts, and what keeps a sign-in apart comes last.
 */
export function accountEnv(id: string, account: ProviderAccount, provider: ChatProvider, baseEnv: Env, variables: Record<string, string> = {}): Env {
    const withVariables = (env: Env): Env => (Object.keys(variables).length === 0 ? env : { ...env, ...variables });
    const home = provider.home;
    const ownFolder = isDefaultAccount(id, account) ? home?.apart?.defaultFolder !== undefined : account.home !== undefined;

    if (home === undefined || !ownFolder) {
        return withVariables(baseEnv);
    }

    const env = { ...baseEnv };

    for (const name of home.loginEnv) {
        delete env[name];
    }

    env[home.env] = accountFolder(id, account, provider, baseEnv);

    return { ...withVariables(env), ...home.apart?.variables(baseEnv) };
}

/* The environment of a CLI started for its default account by a host that keeps no accounts at hand, such as a single prompt. */
export function defaultAccountEnv(provider: ChatProvider, baseEnv: Env): Env {
    return accountEnv(provider.kind, { kind: provider.kind }, provider, baseEnv);
}

interface NamedAccount {
    id: string;
    account: ProviderAccount;
}

/*
 * Whether a conversation of one account can go on under the other: the same CLI, reading the same
 * transcripts. Two Codex accounts over one `home` can, shadow home or not; two Claude folders never.
 */
export function canContinue(from: NamedAccount, to: NamedAccount, providers: AccountProviders, env: Env): boolean {
    if (from.id === to.id) {
        return true;
    }

    const kind = from.account.kind;

    if (kind !== to.account.kind || !isOfferedKind(kind, providers.kinds)) {
        return false;
    }

    const provider = providers.get(kind);

    return transcriptFolder(from.id, from.account, provider, env) === transcriptFolder(to.id, to.account, provider, env);
}

/*
 * An account as the file holds it, or null for one to drop. An unknown kind comes back as it was
 * read, extra fields included; a known kind has to parse and make sense.
 */
export function readAccount(id: string, raw: unknown, providers: AccountProviders, env: Env, host: AccountsHost = DEFAULT_ACCOUNTS_HOST): unknown {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return null;
    }

    const kind = (raw as { kind?: unknown }).kind;

    if (typeof kind !== 'string' || kind === '') {
        return null;
    }

    if (!isOfferedKind(kind, providers.kinds)) {
        return isOfferedKind(id, providers.kinds) ? null : raw;
    }

    const parsed = ProviderAccountSchema.safeParse(raw);
    const reserved = { host, folderVariables: folderVariablesOf(providers) };

    if (!parsed.success || accountProblem(id, parsed.data, providers.get(kind), env, providers.kinds, reserved) !== null) {
        return null;
    }

    return parsed.data;
}
