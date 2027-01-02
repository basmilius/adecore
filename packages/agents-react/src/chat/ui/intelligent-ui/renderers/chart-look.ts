import type { UiProps, UiTone } from '@adecore/intelligent-ui';
import { formatRounded } from '@adecore/ui/format';
import { createContext } from 'react';
import { uiWithUnit } from '../node-text';
import { UI_TONE_COLOR } from '../tones';

export type ChartTones = UiProps<'Chart'>['tones'];

/* A line across the plot, such as a goal or a limit, with the words beside it. */
export interface ChartTarget {
    value: number;
    label: string;
}

/* The tones a chart gives its series, by series key, for every part that colors one. */
export const TonesContext = createContext<ChartTones>(undefined);

export function seriesTone(key: string, tones: ChartTones): UiTone | undefined {
    return tones !== undefined && Object.hasOwn(tones, key) ? tones[key] : undefined;
}

/* A series wears its tone where the chart names one, and otherwise the palette color of its place. */
export function seriesColor(index: number, key: string, tones: ChartTones): string {
    const tone = seriesTone(key, tones);

    return tone === undefined ? `var(--chart-${index + 1})` : UI_TONE_COLOR[tone];
}

export function valueText(value: number | null, unit: string | undefined): string {
    return value === null ? '' : uiWithUnit(formatRounded(value, 2), unit);
}
