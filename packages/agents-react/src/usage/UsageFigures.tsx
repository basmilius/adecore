import { Tooltip } from '@adecore/ui';
import { formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { USAGE_METRICS, useUsageStore, type UsageMetric } from '../state/usage';
import { slotLabel } from './format';
import { useMetricFormat } from './money';
import { canChart, changeOf, type Figures, type UsageView } from './summary';

/* The one place a figure is written, so the switch and the large number never round apart. */
function Figure({ metric, value }: { metric: UsageMetric; value: number | null }) {
    const { full } = useMetricFormat(metric);

    return value === null ? '?' : full(value);
}

function MetricButton({ metric, view, picked }: { metric: UsageMetric; view: UsageView; picked: boolean }) {
    const { t } = useTranslation('agent-usage');
    const charts = canChart(view, metric);

    const button = (
        <button
            type="button"
            aria-pressed={picked}
            aria-disabled={charts ? undefined : true}
            className={clsx(
                'flex shrink-0 flex-col rounded-lg px-3 py-2 text-left text-xs text-text-muted aria-pressed:bg-surface-active',
                charts ? 'hover:bg-surface-hover' : 'cursor-default'
            )}
            onClick={charts ? () => useUsageStore.getState().setMetric(metric) : undefined}
        >
            <span>{t(`dialog.metrics.${metric}`)}</span>
            <span className="font-medium text-text tabular-nums">
                <Figure metric={metric} value={view.totals[metric]} />
            </span>
        </button>
    );

    return charts ? button : <Tooltip label={t('figures.notPerDay')}>{button}</Tooltip>;
}

function useComparison(metric: UsageMetric, now: Figures, before: Figures | null, days: number): string | null {
    const { t } = useTranslation('agent-usage');
    const change = changeOf(now[metric], before?.[metric] ?? null);

    if (change === null) {
        return null;
    }

    return change === 0 ? t('figures.equal', { days }) : t(change > 0 ? 'figures.more' : 'figures.less', { percent: formatPercent(Math.abs(change)), days });
}

interface UsageFiguresProps {
    view: UsageView;
    metric: UsageMetric;
    slot: number | null;
    /* The same figures over the days right before, or null while there is nothing to compare with. */
    before: Figures | null;
}

/* The picked figure in large, and every figure as the switch that picks it. The picked one stays in the row, so the others never move. */
export function UsageFigures({ view, metric, slot, before }: UsageFiguresProps) {
    const { t } = useTranslation('agent-usage');
    const comparison = useComparison(metric, view.totals, before, view.slots.length);
    const note = slot === null ? comparison : slotLabel(view.slots[slot]!);

    return (
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
                <p className="text-xs text-text-muted">
                    {t(`dialog.metrics.${metric}`)}
                    {note !== null && ` · ${note}`}
                </p>
                <p className="text-4xl font-semibold tabular-nums">
                    <Figure metric={metric} value={(slot === null ? view.totals : view.slotTotals[slot]!)[metric]} />
                </p>
            </div>
            <div role="group" aria-label={t('dialog.metric')} className="-mx-3 flex min-w-0 flex-wrap gap-1">
                {USAGE_METRICS.map((id) => (
                    <MetricButton key={id} metric={id} view={view} picked={id === metric} />
                ))}
            </div>
        </div>
    );
}
