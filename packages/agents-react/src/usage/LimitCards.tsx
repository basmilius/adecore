import type { UsageProvider } from '@adecore/agent-contracts';
import { Button, Card, CardGrid, Icon, Tooltip } from '@adecore/ui';
import { LogIn } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AccountDot } from '../agents/AccountDot';
import { useChatHost } from '../host/host';
import { useHostLoginBlocked } from '../host/host-hooks';
import { useChatScope } from '../scope';
import { useProviderAccounts } from '../state/provider-accounts';
import { ChartLogo } from './ChartLogo';
import { PROVIDER_LABELS } from './format';
import { accountNote, isLastKnown, isSignedOut, limitAccountKey, showsWindows, type LimitAccount, type LimitGroup } from './limit-groups';
import { LimitProvenance } from './LimitProvenance';
import { WindowMeter } from './LimitsList';

interface Login {
    /* Why a login cannot open a terminal right now, or null when it can. */
    blocked: string | null;
    open: (account: LimitAccount) => void;
}

function LoginButton({ account, login }: { account: LimitAccount; login: Login }) {
    const { t } = useTranslation('agent-usage');

    const button = (
        <Button
            variant="secondary"
            size="sm"
            className={login.blocked === null ? 'self-start' : undefined}
            disabled={login.blocked !== null}
            onClick={() => login.open(account)}
        >
            <Icon icon={LogIn} size={14} />
            {t('limits.logIn')}
        </Button>
    );

    return login.blocked === null ? (
        button
    ) : (
        <Tooltip label={login.blocked}>
            <span className="inline-flex self-start">{button}</span>
        </Tooltip>
    );
}

function LimitCard({ account, named, now, login }: { account: LimitAccount; named: boolean; now: number; login: Login | null }) {
    const { t } = useTranslation('agent-usage');
    const signedOut = isSignedOut(account);
    const note = signedOut ? null : accountNote(account);
    const plan = signedOut ? null : account.entry?.plan;

    return (
        <Card.Root ground="surface">
            <Card.Header
                title={
                    <span className="flex min-w-0 items-center gap-2">
                        <ChartLogo provider={account.kind} className="shrink-0" />
                        {named ? (
                            <>
                                {/* The logo tells the provider to whoever sees it. */}
                                <span className="sr-only">{PROVIDER_LABELS[account.kind]}</span>
                                <AccountDot color={account.color} />
                                <span className="truncate">{account.name}</span>
                            </>
                        ) : (
                            <span className="truncate">{PROVIDER_LABELS[account.kind]}</span>
                        )}
                    </span>
                }
            >
                {plan ? <span className="me-0 capitalize">{plan}</span> : undefined}
            </Card.Header>
            <Card.Body className="gap-3">
                {!signedOut && account.entry !== null && <LimitProvenance entry={account.entry} now={now} />}
                {signedOut ? (
                    <>
                        <p className="text-xs text-text-muted">{t('limits.signedOutDetail')}</p>
                        {login !== null && <LoginButton account={account} login={login} />}
                    </>
                ) : (
                    <>
                        {note !== null && <p className="text-xs text-text-muted">{note}</p>}
                        {showsWindows(account.entry) &&
                            account.entry?.windows.map((window) => (
                                <WindowMeter key={window.id} window={window} now={now} lastKnown={isLastKnown(account.entry)} />
                            ))}
                    </>
                )}
            </Card.Body>
        </Card.Root>
    );
}

/* A card per account, with a bar for every window its plan has. */
export function LimitCards({ groups, now }: { groups: readonly LimitGroup[]; now: number }) {
    const { openLogin } = useChatHost();
    const scopeId = useChatScope().id;
    const loginCommands = useProviderAccounts((row) => row.accounts?.loginCommands);
    const blocked = useHostLoginBlocked(scopeId);

    const loginFor = (kind: UsageProvider): Login | null =>
        openLogin === null || loginCommands?.[kind] === undefined
            ? null
            : { blocked, open: (account) => void openLogin(scopeId, kind, account.id, account.name) };

    return (
        <CardGrid columns={3} flow="masonry">
            {groups.flatMap((group) =>
                group.accounts.map((account) => (
                    <LimitCard key={limitAccountKey(account)} account={account} named={group.accounts.length > 1} now={now} login={loginFor(group.kind)} />
                ))
            )}
        </CardGrid>
    );
}
