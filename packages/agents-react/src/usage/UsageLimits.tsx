import type { UsageLimitsSnapshot, UsageProvider } from '@adecore/agent-contracts';
import { Button, FormError, Icon, SectionLabel, Segmented, Tooltip } from '@adecore/ui';
import { ListRestart } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatScope } from '../scope';
import { PROVIDER_LABELS } from './format';
import { hasSeveralAccounts } from './limit-groups';
import { LimitCards } from './LimitCards';
import { useAnswering, useLimitGroups, useUsageLimits } from './limits';
import { useLimitsRefresh } from './limits-refresh';

type Filter = UsageProvider | 'all';

/*
 * What is left of each plan, asked of the CLIs themselves, a card per account. Nothing here reads a
 * credential: every CLI holds its own login and answers the question when the daemon starts one and asks.
 */
export function UsageLimits() {
    const { t } = useTranslation('agent-usage');
    const limits = useUsageLimits();
    const groups = useLimitGroups(limits);
    const scopeId = useChatScope().id;
    const [filter, setFilter] = useState<Filter>('all');

    const filterable = groups.length > 1 && hasSeveralAccounts(groups);
    const current = filterable && groups.some((group) => group.kind === filter) ? filter : 'all';

    return (
        <section className="flex flex-col gap-3">
            <div className="flex min-h-8 items-center gap-3">
                <SectionLabel render={<h2 />} className="grow">
                    {t('limits.title')}
                </SectionLabel>
                <LimitsRefresh key={scopeId} limits={limits} />
                {filterable && (
                    <Segmented<Filter>
                        value={current}
                        options={[
                            { id: 'all', label: t('dialog.accounts.all') },
                            ...groups.map((group) => ({ id: group.kind, label: PROVIDER_LABELS[group.kind] }))
                        ]}
                        onValueChange={setFilter}
                        label={t('limits.filter')}
                    />
                )}
            </div>
            <p className="text-xs text-text-muted">{t('limits.explain')}</p>
            {limits === null && <p className="text-xs text-text-muted">{t('limits.notRead')}</p>}
            <LimitCards groups={current === 'all' ? groups : groups.filter((group) => group.kind === current)} />
        </section>
    );
}

function LimitsRefresh({ limits }: { limits: UsageLimitsSnapshot | null }) {
    const { t } = useTranslation('agent-usage');
    const answering = useAnswering(useChatScope().transport);
    const { busy, failed, read } = useLimitsRefresh(limits);

    return (
        <div className="flex flex-col items-end gap-1">
            <Tooltip label={answering ? t('limits.refreshHint') : t('limits.offline')}>
                <span>
                    <Button size="sm" variant="secondary" disabled={!answering || busy} onClick={() => void read()}>
                        <Icon icon={ListRestart} size={14} />
                        {busy ? t('limits.reading') : t('limits.refresh')}
                    </Button>
                </span>
            </Tooltip>
            {failed && <FormError className="max-w-80">{t('limits.refreshFailed')}</FormError>}
        </div>
    );
}
