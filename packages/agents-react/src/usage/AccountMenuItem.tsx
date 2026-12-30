import { USAGE_PROVIDERS, type AgentKind, type UsageLimitsProvider, type UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { Menu, Tooltip, useNow } from '@adecore/ui';
import { useFormatLocale } from '@adecore/ui/format';
import type { TFunction } from 'i18next';
import type { ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { limitsOfAccount } from '../agents/account-limits';
import { useUsage } from '../state/usage';
import { AccountUsage } from './AccountUsage';
import { explain, isLastKnown, isOld, lastKnownLabel, showsWindows } from './limit-groups';
import { LimitProvenance } from './LimitProvenance';
import { useUsageLimits } from './limits';
import { WindowLine } from './LimitsList';

const MINUTE_MS = 60_000;

/* Every window of an account on a line of its own, in columns as wide as their longest value, so no name is cut off. */
function AccountWindows({ entry, now }: { entry: UsageLimitsProvider; now: number }) {
    useFormatLocale();
    const note = explain(entry);

    return (
        <span className="grid grid-cols-[max-content_88px_minmax(34px,max-content)_minmax(46px,max-content)] gap-x-2.5 gap-y-1 py-1 whitespace-nowrap">
            {note === null && isOld(entry, now) && (
                <span className="col-span-full w-0 min-w-full whitespace-normal">
                    <LimitProvenance entry={entry} now={now} />
                </span>
            )}
            {note !== null && (
                // No width of its own, so the sentence wraps to the columns instead of widening them.
                <span className="col-span-full w-0 min-w-full whitespace-normal text-status-needs-you">
                    {note} {lastKnownLabel(entry, now)}
                </span>
            )}
            {entry.windows.map((window) => (
                <WindowLine
                    key={window.id}
                    window={window}
                    now={now}
                    lastKnown={isLastKnown(entry)}
                    className="col-span-full grid grid-cols-subgrid items-center"
                />
            ))}
        </span>
    );
}

/* Null for a CLI without a plan to read and for an account the host does not read. */
function limitsHint(
    kind: AgentKind,
    account: string,
    limits: UsageLimitsSnapshot | null,
    failed: boolean,
    now: number,
    t: TFunction<'agent-usage'>
): ReactNode {
    if (limits === null) {
        return (USAGE_PROVIDERS as readonly string[]).includes(kind) ? t(failed ? 'limits.unreachable' : 'limits.loading') : null;
    }

    const entry = limitsOfAccount(limits, account);

    if (entry === null) {
        return null;
    }

    return showsWindows(entry) ? <AccountWindows entry={entry} now={now} /> : explain(entry);
}

export interface AccountMenuItemProps {
    kind: AgentKind;

    /* By id; left out, it is the CLI's own account. */
    account?: string;

    /* What stands before the name: the account's dot, or the CLI's icon on a row that stands for the whole CLI. */
    mark: ReactNode;

    name: string;

    /* What follows the name, such as a tag. */
    children?: ReactNode;

    /* Makes it a choice inside a `Menu.RadioGroup`. */
    value?: string;

    /* Disables the row, and its tooltip gives this reason instead of the limits. */
    disabledReason?: string | null;

    onClick?(): void;
    'aria-label'?: string;
    className?: string;
    ref?: Ref<HTMLElement>;
}

/*
 * An account as a row of a menu, with every window of its plan in a tooltip. The row asks the host for the limits when
 * it mounts, so mount it only while its menu is open, as the children of a `Menu.Popup` are.
 */
export function AccountMenuItem({ kind, account = kind, mark, name, children, value, disabledReason = null, ...props }: AccountMenuItemProps) {
    const { t } = useTranslation('agent-usage');
    const limits = useUsageLimits();
    const failed = useUsage((usage) => usage.limitsFailed);
    // One clock, so the row and its tooltip never tell two different times.
    const now = useNow(MINUTE_MS);
    const hint = disabledReason ?? limitsHint(kind, account, limits, failed, now, t);
    // Typing in the menu goes by the name, also past a mark with letters of its own.
    const item = { ...props, label: name, disabled: disabledReason !== null };

    const row = (
        <span className="flex min-w-0 grow items-center gap-2">
            {mark}
            <span className="truncate">{name}</span>
            {children}
            <AccountUsage entry={limitsOfAccount(limits, account)} now={now} />
        </span>
    );

    return (
        <Tooltip label={hint} disabled={hint === null} side="right" sideOffset={12} width={typeof hint === 'string' ? 'text' : 'content'}>
            {value === undefined ? (
                <Menu.Item {...item}>{row}</Menu.Item>
            ) : (
                <Menu.RadioItem {...item} value={value}>
                    {row}
                </Menu.RadioItem>
            )}
        </Tooltip>
    );
}
