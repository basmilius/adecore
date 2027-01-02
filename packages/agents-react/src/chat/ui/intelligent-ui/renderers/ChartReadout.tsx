import { useContext } from 'react';
import type { UiChartData } from '../chart-data';
import { seriesColor, TonesContext, valueText } from './chart-look';

export function ChartReadout({ chart, index, left, unit }: { chart: UiChartData; index: number; left: number; unit: string | undefined }) {
    const tones = useContext(TonesContext);

    return (
        <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-1 flex w-max max-w-56 -translate-x-1/2 flex-col gap-0.5 rounded-md bg-surface-raised px-2 py-1 text-xs shadow-raised"
            style={{ left }}
        >
            <span className="font-medium wrap-anywhere text-text">{chart.labels[index]}</span>
            {chart.series.map((series, at) => (
                <span key={series.key} className="flex items-center gap-1.5 text-text-muted tabular-nums">
                    <span className="size-2 rounded-xs" style={{ backgroundColor: seriesColor(at, series.key, tones) }} />
                    {chart.series.length > 1 && <span>{series.key}</span>}
                    <span className="text-text">{valueText(series.values[index] ?? null, unit)}</span>
                </span>
            ))}
        </div>
    );
}
