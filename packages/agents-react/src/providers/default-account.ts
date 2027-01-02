import type { AgentKind } from '@adecore/agent-contracts';
import { topAccountEntry, type AccountEntry } from '../agents/accounts';
import { accountFor, useChatPreferences } from '../chat/preferences';
import { useHostCanReorderAccounts } from '../host/host-hooks';
import { useChatScope } from '../scope';
import { knownAccounts, useProviderAccounts } from '../state/provider-accounts';

/* The account a new chat of a CLI starts on, by id; null when every account is off. */
export type DefaultAccountOf = (kind: AgentKind, entries: readonly AccountEntry[]) => string | null;

/* The top account that is on, or the one picked on this client for a machine that keeps no order of its accounts. */
export function useDefaultAccountOf(): DefaultAccountOf {
    const { id: scopeId } = useChatScope();
    const canReorder = useHostCanReorderAccounts(scopeId);
    const preferences = useChatPreferences();
    const accounts = useProviderAccounts(knownAccounts);

    return (kind, entries) => (canReorder ? (topAccountEntry(entries)?.id ?? null) : (accountFor(preferences, scopeId, kind, accounts) ?? kind));
}
