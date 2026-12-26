import { copyFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
    orderedAccountIds,
    ProviderAccountIdSchema,
    ProviderAccountSchema,
    type AgentKind,
    type ProviderAccount,
    type ProviderAccountMap
} from '@adecore/agent-contracts';
import { isNotFound } from '@adecore/utils/errors';
import { writeAtomic } from '@adecore/utils/fs';
import { CodedError } from '../../coded-error.ts';
import { errorText } from '../../error-text.ts';
import type { ChatProvider } from '../provider.ts';
import {
    accountFolder,
    accountProblem,
    defaultFolder,
    expandHome,
    folderVariablesOf,
    isDefaultAccount,
    isOfferedKind,
    readAccount,
    withDefaults,
    type AccountProviders,
    type Env
} from './accounts.ts';
import { DEFAULT_ACCOUNTS_HOST, redactVariables, type AccountsHost } from './variables.ts';

const FILE_VERSION = 1;

export function accountsPath(home: string): string {
    return join(home, 'providers.json');
}

/*
 * The accounts as the file holds them. A known kind is a parsed account; an unknown one is the entry
 * exactly as it was read, so a newer version's fields survive this one writing the file.
 */
export type StoredAccounts = Record<string, unknown>;

/*
 * The next write holds only the accounts that were read, so what a person wrote in the others by hand has to be found
 * somewhere. A copy that cannot be made is said and never keeps the host from starting.
 */
async function keepUnread(path: string, what: string): Promise<void> {
    const copy = `${path}.unreadable`;

    try {
        await copyFile(path, copy);
        console.error(`Could not read ${what} in ${path}; a copy of the file is in ${copy}`);
    } catch (e) {
        console.error(`Could not read ${what} in ${path}, and could not copy the file:`, errorText(e));
    }
}

/* Every entry that does not parse is dropped on its own; a file that is not JSON at all reads as none. Either leaves a copy of the file beside it. */
export async function readAccounts(path: string, providers: AccountProviders, env: Env, host: AccountsHost = DEFAULT_ACCOUNTS_HOST): Promise<StoredAccounts> {
    let parsed: unknown;

    try {
        parsed = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
        if (isNotFound(e)) {
            return {};
        }

        if (e instanceof SyntaxError) {
            await keepUnread(path, 'the accounts');

            return {};
        }

        throw e;
    }

    const entries = typeof parsed === 'object' && parsed !== null ? (parsed as { accounts?: unknown }).accounts : null;

    if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
        await keepUnread(path, 'the accounts');

        return {};
    }

    const stored: StoredAccounts = {};
    const dropped: string[] = [];

    for (const [id, raw] of Object.entries(entries)) {
        const account = ProviderAccountIdSchema.safeParse(id).success ? readAccount(id, raw, providers, env, host) : null;

        if (account === null) {
            dropped.push(id);
        } else {
            stored[id] = account;
        }
    }

    if (dropped.length > 0) {
        await keepUnread(path, dropped.join(', '));
    }

    return stored;
}

export async function writeAccounts(path: string, stored: StoredAccounts): Promise<void> {
    await writeAtomic(path, `${JSON.stringify({ version: FILE_VERSION, accounts: stored }, null, 2)}\n`, 0o600);
}

/* What a client reads of an entry of a kind it may not know either: the fields this version knows. */
function wireAccount(entry: unknown): ProviderAccount {
    const parsed = ProviderAccountSchema.safeParse(entry);

    if (!parsed.success) {
        return { kind: String((entry as { kind?: unknown }).kind) };
    }

    return parsed.data.env === undefined ? parsed.data : { ...parsed.data, env: redactVariables(parsed.data.env) };
}

export function wireAccounts(stored: StoredAccounts, kinds: readonly AgentKind[]): ProviderAccountMap {
    return withDefaults(Object.fromEntries(Object.entries(stored).map(([id, entry]) => [id, wireAccount(entry)])), kinds);
}

export class InvalidAccountError extends CodedError<'invalid-account'> {
    constructor(message: string) {
        super('invalid-account', message);
    }
}

function storedFolders(entry: unknown): Pick<ProviderAccount, 'home' | 'shadowHome'> {
    const parsed = ProviderAccountSchema.safeParse(entry);

    return parsed.success ? { home: parsed.data.home, shadowHome: parsed.data.shadowHome } : {};
}

/*
 * What is wrong with the folders of an account a person points somewhere new, or null. An account
 * whose folders did not change is left alone, so one whose folder went missing can still be renamed.
 */
function linkProblem(
    id: string,
    account: ProviderAccount,
    before: unknown,
    provider: ChatProvider,
    env: Env,
    isDirectory: (path: string) => boolean
): string | null {
    if (isDefaultAccount(id, account) || provider.home === undefined || account.home === undefined) {
        return null;
    }

    const was = storedFolders(before);

    if (was.home === account.home && was.shadowHome === account.shadowHome) {
        return null;
    }

    for (const folder of [account.home, account.shadowHome]) {
        if (folder !== undefined && !isDirectory(expandHome(folder, env))) {
            return `${folder} is not a folder on this machine`;
        }
    }

    if (accountFolder(id, account, provider, env) === resolve(defaultFolder(provider, env))) {
        return `${defaultFolder(provider, env)} is the folder of the default ${provider.name} account`;
    }

    return null;
}

/*
 * The whole map a person saved, as the file will hold it. A mistake in an account of a known kind
 * refuses the save; an account of an unknown kind keeps the entry the file had under its id, which a
 * client that knows the kind no better than this host could only have cut short. Sensitive values
 * are still in it: the caller puts them in the keychain before the file is written.
 */
export function acceptAccounts(
    saved: ProviderAccountMap,
    before: StoredAccounts,
    providers: AccountProviders,
    env: Env,
    isDirectory: (path: string) => boolean,
    host: AccountsHost = DEFAULT_ACCOUNTS_HOST,
    // The one field a request other than a save sets: `accounts.reorder` the order, `accounts.shareConfig` the sharing.
    take?: KeptField
): StoredAccounts {
    const stored: StoredAccounts = {};
    const reserved = { host, folderVariables: folderVariablesOf(providers) };

    for (const [id, account] of Object.entries(withDefaults(saved, providers.kinds))) {
        if (!isOfferedKind(account.kind, providers.kinds)) {
            if (isOfferedKind(id, providers.kinds)) {
                throw new InvalidAccountError(`"${id}" is the id of the default ${id} account`);
            }

            const kept = before[id];
            const keptKind = typeof kept === 'object' && kept !== null ? (kept as { kind?: unknown }).kind : undefined;
            stored[id] = keptKind === account.kind ? kept : account;

            continue;
        }

        const provider = providers.get(account.kind);

        const problem =
            accountProblem(id, account, provider, env, providers.kinds, reserved) ?? linkProblem(id, account, before[id], provider, env, isDirectory);

        if (problem !== null) {
            throw new InvalidAccountError(`${id}: ${problem}`);
        }

        stored[id] = withKeptFields(account, before[id], take);
    }

    return stored;
}

type KeptField = 'order' | 'shareConfig';

/*
 * Only `accounts.reorder` moves an account and only `accounts.shareConfig` shares its setup, so a save
 * keeps what the file has: an older client strips both fields, and a newer one may send what it read
 * before a change elsewhere.
 */
function withKeptFields(account: ProviderAccount, before: unknown, take: KeptField | undefined): ProviderAccount {
    const { order: sentOrder, shareConfig: sentShare, ...rest } = account;
    const kept = typeof before === 'object' && before !== null ? (before as { order?: unknown; shareConfig?: unknown }) : {};
    const order = take === 'order' ? sentOrder : kept.order;
    const shareConfig = take === 'shareConfig' ? sentShare : kept.shareConfig;

    return {
        ...rest,
        ...(typeof order === 'number' ? { order } : {}),
        ...(typeof shareConfig === 'boolean' ? { shareConfig } : {})
    };
}

/* The map with the accounts of one CLI in this order; one of that CLI not named, such as one made meanwhile, follows in the order it had. */
export function reorderedAccounts(accounts: ProviderAccountMap, kind: AgentKind, ids: readonly string[]): ProviderAccountMap {
    if (new Set(ids).size !== ids.length) {
        throw new InvalidAccountError('an account is named twice in the order');
    }

    for (const id of ids) {
        const account = accounts[id];

        if (account === undefined) {
            throw new InvalidAccountError(`${id}: no account on this machine has that id`);
        }

        if (account.kind !== kind) {
            throw new InvalidAccountError(`${id}: it is an account of ${account.kind}, not of ${kind}`);
        }
    }

    const order = [...ids, ...orderedAccountIds(accounts, kind).filter((id) => !ids.includes(id))];
    const reordered: ProviderAccountMap = { ...accounts };

    for (const [place, id] of order.entries()) {
        reordered[id] = { ...accounts[id], order: place } as ProviderAccount;
    }

    return reordered;
}
