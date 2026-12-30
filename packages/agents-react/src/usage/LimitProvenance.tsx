import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { checkedLabel, isLastKnown, isOld, showsWindows } from './limit-groups';

export function LimitProvenance({ entry, now }: { entry: UsageLimitsProvider; now: number }) {
    const { t } = useTranslation('agent-usage');
    const old = isOld(entry, now);
    const when = checkedLabel(entry, now);

    if (!showsWindows(entry)) {
        return null;
    }

    return (
        <p className={clsx('flex flex-wrap gap-x-2 text-xs', old ? 'text-status-needs-you' : 'text-text-muted')}>
            {isLastKnown(entry) && <span>{t('limits.lastKnown')}</span>}
            <span>{when === null ? t('limits.checked.unknown') : t('limits.checked.updated', { when })}</span>
            {old && <span>{t('limits.checked.old')}</span>}
        </p>
    );
}
