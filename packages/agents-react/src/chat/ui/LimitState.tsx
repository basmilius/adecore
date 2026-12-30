import { Switch, Button, ButtonGroup, Icon, Menu, messageOf, Pill, Tooltip, useNow } from '@adecore/ui';
import { useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronDown, Hourglass } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { continueTargets, hasUnreadAccount } from '../../agents/account-limits';
import { AccountDot } from '../../agents/AccountDot';
import { canContinueOn, type AccountEntry } from '../../agents/accounts';
import type { ChatThreadInfo } from '../../chat-sink';
import { useChatHost } from '../../host/host';
import { useHostResumeAtReset } from '../../host/host-hooks';
import { useChatScope, type ChatScope } from '../../scope';
import { useChats } from '../../state/chats';
import { useUsageStore } from '../../state/usage';
import { isConnectionError, whenOpen } from '../../transport';
import { AccountMenuItem } from '../../usage/AccountMenuItem';
import { useUsageLimits } from '../../usage/limits';
import { useAccountChoice, type AccountChoice } from '../account-choice';
import { useChatActions } from '../actions';
import { limitView } from '../logic/limit';

// A time a limit names reads as a clock today and with its day after that, so the words follow the minute.
const MINUTE_MS = 60_000;

// Reading an account's plan starts its CLI, so an account nobody used yet is read at most this often per host.
const UNREAD_REFRESH_MS = 5 * MINUTE_MS;
const MAX_UNREAD_READS = 3;
const refreshedAt = new Map<string, number>();

/*
 * The host reads the plan of an account other than a CLI's default one only while it is in use, so
 * an account that could take the chat over may have no numbers yet. The dock asks for them while the
 * link is up, and again for as long as `unread` stays true, up to `MAX_UNREAD_READS` times.
 */
function useUnreadAccounts(scope: ChatScope, unread: boolean): void {
    useEffect(() => {
        if (!unread) {
            return;
        }

        const { id, transport } = scope;
        let live = true;
        let reads = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const read = async (): Promise<void> => {
            clearTimeout(timer);

            if (!live || transport.status !== 'open' || reads >= MAX_UNREAD_READS) {
                return;
            }

            const last = refreshedAt.get(id);
            const wait = last === undefined ? 0 : last + UNREAD_REFRESH_MS - Date.now();

            if (wait > 0) {
                timer = setTimeout(() => void read(), wait);

                return;
            }

            reads += 1;
            refreshedAt.set(id, Date.now());

            try {
                const snapshot = await transport.request('usage.refreshLimits', {});

                if (live) {
                    useUsageStore.getState().setLimits(id, snapshot);
                }
            } catch (error) {
                // The link went before the host could answer, so the read does not count and waits for the link to open.
                if (isConnectionError(error)) {
                    reads -= 1;
                    refreshedAt.delete(id);

                    return;
                }
            }

            void read();
        };

        const offStatus = whenOpen(transport, () => void read());

        return () => {
            live = false;
            clearTimeout(timer);
            offStatus();
        };
    }, [scope, unread]);
}

/*
 * The chat's own "Resume at reset". It only counts while the host allows it, so with the host's
 * switch off it stands off and says where that switch is.
 */
function ResumeAtResetToggle({ chatId, info }: { chatId: string; info: ChatThreadInfo }) {
    const host = useChatHost();
    const { t } = useTranslation('agent-chat');
    const { id } = useChatScope();
    const actions = useChatActions();
    const machineAllows = useHostResumeAtReset(id);

    const set = (on: boolean): void => {
        void actions
            .configure(chatId, { resumeAtReset: on })
            .catch((e: unknown) => host.notify({ kind: 'error', title: t('limit.toggleFailed'), description: messageOf(e) }));
    };

    return (
        <Tooltip label={machineAllows ? t('limit.toggle') : t('limit.machineOff')}>
            {/* A disabled switch does not take the pointer, so the tooltip hangs on a wrapper. */}
            <span className="inline-flex shrink-0">
                <Switch checked={machineAllows && info.resumeAtReset !== false} onCheckedChange={set} label={t('limit.toggle')} disabled={!machineAllows} />
            </span>
        </Tooltip>
    );
}

/*
 * Another account of the chat's CLI with room, only ever offered since it spends someone's other plan, and
 * never remembered. One that reads the chat's conversation takes it over; any other goes on in a fork.
 */
function ContinueOn({ chatId, info, choice, now }: { chatId: string; info: ChatThreadInfo; choice: AccountChoice; now: number }) {
    const host = useChatHost();
    const { t } = useTranslation('agent-chat');
    const scope = useChatScope();
    const actions = useChatActions();
    const limits = useUsageLimits();
    const [busy, setBusy] = useState(false);
    const targets = continueTargets(choice.accounts, limits, info.provider, info.account, now).filter((target) =>
        choice.offered.some((entry) => entry.id === target.id)
    );
    const unread = limits !== null && hasUnreadAccount(choice.accounts, limits, info.provider, info.account);

    useUnreadAccounts(scope, unread);

    const target = targets[0];

    if (target === undefined) {
        return null;
    }

    const go = (entry: AccountEntry): void => {
        setBusy(true);

        actions
            .continueOn(chatId, entry.id)
            .catch((e: unknown) =>
                host.notify({
                    kind: 'error',
                    title: t('limit.continueFailed', { account: choice.nameOf(entry) }),
                    description: messageOf(e)
                })
            )
            .finally(() => setBusy(false));
    };

    const name = choice.nameOf(target);
    const split = targets.length > 1;

    const suggestion = (
        <Tooltip label={t('limit.continueOnTip', { account: name })}>
            <Button
                variant="secondary"
                size="sm"
                className={clsx('min-w-0 gap-1.5 whitespace-nowrap', split && 'rounded-r-none')}
                disabled={busy}
                aria-label={t('limit.continueOnAria', { account: name })}
                onClick={() => go(target)}
            >
                <span className="shrink-0">{t('limit.continueOn')}</span>
                <AccountDot color={target.account.color} className="size-1.75 shrink-0" />
                <span className="truncate">{name}</span>
            </Button>
        </Tooltip>
    );

    if (!split) {
        return suggestion;
    }

    return (
        <ButtonGroup className="min-w-0">
            {suggestion}
            <Menu.Root>
                <Tooltip label={t('limit.chooseAccount')} name>
                    <Menu.Trigger render={<Button variant="secondary" size="sm" className="-ml-px rounded-l-none border-l-0 px-1.5" disabled={busy} />}>
                        <Icon icon={ChevronDown} size={14} />
                    </Menu.Trigger>
                </Tooltip>
                <Menu.Popup align="end" className="min-w-64">
                    <Menu.Group>
                        <Menu.GroupLabel>{t('limit.continueOn')}</Menu.GroupLabel>
                        <ContinueOnRows targets={targets} info={info} choice={choice} onPick={go} />
                    </Menu.Group>
                </Menu.Popup>
            </Menu.Root>
        </ButtonGroup>
    );
}

function ContinueOnRows({
    targets,
    info,
    choice,
    onPick
}: {
    targets: AccountEntry[];
    info: ChatThreadInfo;
    choice: AccountChoice;
    onPick(entry: AccountEntry): void;
}) {
    const { t } = useTranslation('agent-chat');

    return targets.map((entry) => {
        const name = choice.nameOf(entry);
        const fork = !canContinueOn(choice.accounts, info.provider, info.account, entry.id);

        return (
            <AccountMenuItem
                key={entry.id}
                kind={info.provider}
                account={entry.id}
                mark={<AccountDot color={entry.account.color} />}
                name={name}
                aria-label={t(fork ? 'limit.continueInForkAria' : 'limit.continueOnAria', { account: name })}
                onClick={() => onPick(entry)}
            >
                {/* Not a `Menu.Hint`, which goes to the end of the row, where the usage already stands. */}
                {fork && <span className="shrink-0 text-xs text-text-faint">{t('limit.inFork')}</span>}
            </AccountMenuItem>
        );
    });
}

/* At the top of the composer while the last turn stopped on a limit: what stopped it, when it goes on, and the switch. */
export function LimitDock({ chatId, info }: { chatId: string; info: ChatThreadInfo }) {
    const { t } = useTranslation('agent-chat');
    useFormatLocale();
    const now = useNow(MINUTE_MS, info.limit !== undefined);
    const choice = useAccountChoice(info.provider, info.account, chatId);
    const view = limitView(info, now);

    if (view === null) {
        return null;
    }

    // With a choice of accounts the line names the one that ran into the limit.
    const account = choice === null ? null : choice.current === null ? choice.currentId : choice.nameOf(choice.current);
    const detail = account === null ? view.detail : view.detail === null ? account : `${account} · ${view.detail}`;

    /*
     * The title keeps room to name the limit. Narrower, the account name truncates and the switch drops its
     * words, which its tooltip and label still say; only a composer too narrow for even that wraps the actions.
     */
    return (
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5 @max-md/composer:flex-wrap">
            <span className="flex min-w-40 grow basis-0 items-center gap-2">
                <Icon icon={Hourglass} size={16} className="shrink-0 text-text-faint" />
                <span className="flex min-w-0 grow flex-col">
                    <span className="truncate text-sm text-text">{view.title}</span>
                    {detail !== null && <span className="truncate text-xs tabular-nums text-text-faint">{detail}</span>}
                </span>
            </span>
            <span className="ml-auto flex max-w-full min-w-0 items-center gap-2">
                {choice !== null && info.limit?.kind === 'usage' && <ContinueOn chatId={chatId} info={info} choice={choice} now={now} />}
                <span className="shrink-0 text-xs text-text-muted @max-lg/composer:hidden">{t('limit.toggle')}</span>
                <ResumeAtResetToggle chatId={chatId} info={info} />
            </span>
        </div>
    );
}

/* The same state in a chat node's header, read from the status every client gets, so a node nobody opened says it too. */
export function LimitPill({ chatId }: { chatId: string }) {
    const { keyOf } = useChatScope();
    const info = useChats((s) => s.statusByKey[keyOf(chatId)]?.info);
    useFormatLocale();
    const now = useNow(MINUTE_MS, info?.limit !== undefined);
    const view = info === undefined ? null : limitView(info, now);

    if (info === undefined || view === null) {
        return null;
    }

    return (
        <>
            <Tooltip label={view.detail === null ? view.title : `${view.title}. ${view.detail}`}>
                <Pill className="tabular-nums" icon={<Icon icon={Hourglass} size={12} />}>
                    {view.pill}
                </Pill>
            </Tooltip>
            <ResumeAtResetToggle chatId={chatId} info={info} />
        </>
    );
}
