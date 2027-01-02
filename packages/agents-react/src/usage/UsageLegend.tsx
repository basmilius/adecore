import type { UsageProvider } from '@adecore/agent-contracts';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { UsageMetric } from '../state/usage';
import { ChartLogo } from './ChartLogo';
import { PROVIDER_LABELS } from './format';
import { useMetricFormat } from './money';
import { useModelNames, useProjectLook } from './names';
import { OTHER_KEY, type Breakdown, type Series } from './series';
import type { ProjectRow, UsageView } from './summary';

function ProjectName({ row }: { row: ProjectRow }) {
    return useProjectLook(row).name;
}

interface SeriesNameProps {
    split: Breakdown;
    series: Series;
    view: UsageView;
}

function SeriesName({ split, series, view }: SeriesNameProps) {
    const { t } = useTranslation('agent-usage');
    const nameOf = useModelNames();

    if (series.key === OTHER_KEY) {
        return series.members.length === 1 ? t('rows.other') : t('chart.other', { value: formatNumber(series.members.length) });
    }

    if (split === 'providers') {
        return PROVIDER_LABELS[series.key as UsageProvider];
    }

    if (split === 'models') {
        const row = view.models.find((model) => model.key === series.key)!;

        return nameOf(row.provider, row.model);
    }

    return <ProjectName row={view.projects.find((project) => project.key === series.key)!} />;
}

interface UsageLegendProps {
    split: Breakdown;
    series: readonly Series[];
    view: UsageView;
    metric: UsageMetric;
    slot: number | null;
    /* The entry that is pressed, and the one the filter follows, which a pointer can be on for a moment. */
    pinned: string | null;
    active: string | null;
    onOver(key: string | null): void;
    onPin(key: string | null): void;
}

/* What each color is and comes to, in the period or the slot that is pointed at. Pressing an entry keeps it as a filter. */
export function UsageLegend({ split, series, view, metric, slot, pinned, active, onOver, onPin }: UsageLegendProps) {
    const format = useMetricFormat(metric);
    const written = (value: number | null): string => (value === null ? '' : format.full(value));

    return (
        <div className="-ml-1.5 flex min-w-0 flex-wrap gap-x-1">
            {series.map((entry) => {
                const whole = written(entry.figures[metric]);

                return (
                    <button
                        key={entry.key}
                        type="button"
                        aria-pressed={pinned === entry.key}
                        className={clsx(
                            'flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-xs transition-opacity hover:bg-surface-hover aria-pressed:bg-surface-active',
                            active !== null && active !== entry.key && 'opacity-45'
                        )}
                        onPointerEnter={() => onOver(entry.key)}
                        onPointerLeave={() => onOver(null)}
                        onClick={() => onPin(pinned === entry.key ? null : entry.key)}
                    >
                        {split === 'providers' ? (
                            <ChartLogo provider={entry.key as UsageProvider} className="shrink-0" />
                        ) : (
                            <span className="size-2.5 shrink-0 rounded-xs" style={{ background: entry.color }} />
                        )}
                        <span className="max-w-48 truncate">
                            <SeriesName split={split} series={entry} view={view} />
                        </span>
                        {/* The amount of the period keeps its width under the one of a day, so the entries after it stay put. */}
                        <span className="grid text-left whitespace-nowrap text-text-muted tabular-nums *:[grid-area:1/1]">
                            <span>{slot === null ? whole : written(entry.slots[slot]![metric])}</span>
                            <span aria-hidden className="invisible">
                                {whole}
                            </span>
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
