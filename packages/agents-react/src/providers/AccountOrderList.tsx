import { Icon, moveItem, Pill, Tooltip, useListReorder } from '@adecore/ui';
import { ChevronRight, GripVertical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AccountDot } from '../agents/AccountDot';
import { ACCOUNT_TONE_CLASSES, accountName, accountStatusLine, topAccountEntry, type AccountEntry, type AccountLogin } from '../agents/accounts';

interface AccountOrderListProps {
    entries: readonly AccountEntry[];
    providerName: string;
    login: AccountLogin;
    /* Null while the machine keeps no order, which draws the rows without handles. */
    onReorder: ((ids: string[]) => void) | null;
    onPickAccount(id: string): void;
}

/* The accounts of one CLI in the person's order, dragged by their handle or moved with Alt+Up and Alt+Down; the top one that is on is tagged as the default. */
export function AccountOrderList({ entries, providerName, login, onReorder, onPickAccount }: AccountOrderListProps) {
    const { t } = useTranslation('agent-providers');
    const top = topAccountEntry(entries);
    const reorder = entries.length >= 2 ? onReorder : null;

    const order = useListReorder({
        count: entries.length,
        handle: true,
        onReorder: (from, to) =>
            reorder?.(
                moveItem(
                    entries.map((entry) => entry.id),
                    from,
                    to
                )
            )
    });

    return (
        <>
            {entries.map((entry, index) => {
                const status = accountStatusLine(entry.status, login === 'terminal');
                const name = accountName(entry, providerName);

                return (
                    <div
                        key={entry.id}
                        className={`flex w-full min-w-0 items-center first:rounded-t-xl last:rounded-b-xl hover:bg-surface-hover ${order.dragging === index ? 'opacity-50' : ''}`}
                        {...(reorder === null ? {} : order.rowProps(index))}
                    >
                        {reorder !== null && (
                            <Tooltip label={t('cli.reorderHandle', { account: name })}>
                                <span
                                    aria-hidden
                                    className="flex shrink-0 cursor-grab items-center self-stretch pl-3 text-text-faint"
                                    {...order.handleProps(index)}
                                >
                                    <Icon icon={GripVertical} size={14} />
                                </span>
                            </Tooltip>
                        )}
                        <button
                            type="button"
                            aria-keyshortcuts={reorder === null ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
                            className={`flex min-w-0 grow items-center gap-3 py-3 pr-4.5 text-left ${reorder === null ? 'pl-4.5' : 'pl-2.5'}`}
                            onClick={() => onPickAccount(entry.id)}
                        >
                            <AccountDot color={entry.account.color} />
                            <span className="min-w-0 truncate text-sm text-text">{name}</span>
                            {entries.length >= 2 && entry.id === top?.id && <Pill size="sm">{t('cli.defaultTag')}</Pill>}
                            <span className={`ml-auto shrink-0 text-xs ${ACCOUNT_TONE_CLASSES[status.tone]}`}>{status.text}</span>
                            <Icon icon={ChevronRight} size={14} className="shrink-0 text-text-faint" />
                        </button>
                    </div>
                );
            })}
        </>
    );
}
