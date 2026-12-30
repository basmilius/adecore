import type { UiProps } from '@adecore/intelligent-ui';
import { Meter, SegmentBar } from '@adecore/ui';
import { formatPercent, formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { uiChildrenOf, uiNodeLabel, uiWithUnit } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_COLOR, UI_TONE_TEXT } from '../tones';
import { UI_ROW, UI_ROWS } from './rows';

/* A value against its limit, unlike Progress no word on work that runs. Without a max the value stands alone, as a percentage would. */
export function MeterRenderer({ node, children }: UiRendererProps<UiProps<'Meter'>>) {
    const { t } = useTranslation('agent-chat');
    const { value, max, mark, unit, tone, detail } = node.props;
    const figure = uiWithUnit(formatRounded(value, 2), unit);
    const limit = max === undefined ? null : uiWithUnit(formatRounded(max, 2), unit);
    const toned = tone !== undefined && tone !== 'neutral';
    const described = detail !== undefined && detail !== '';
    const label = uiNodeLabel(node);
    const marked = mark === undefined ? '' : t('blocks.meter.mark', { mark: uiWithUnit(formatRounded(mark, 2), unit) });

    const said = [limit === null ? figure : t('blocks.meter.reading', { value: figure, max: limit }), marked, toned ? t(`blocks.event.tone.${tone}`) : '']
        .filter((part) => part !== '')
        .join(', ');

    return (
        <div className="flex flex-col gap-1.5">
            {/* The meter under it says the same to a screen reader, with the mark and the tone in words. */}
            <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 wrap-break-word text-text">{children}</span>
                <span aria-hidden className="shrink-0 text-text-muted tabular-nums">
                    <span className={clsx('text-base font-semibold', toned ? UI_TONE_TEXT[tone] : 'text-text')}>{figure}</span>
                    {limit !== null && !(unit === '%' && max === 100) && ` ${t('blocks.meter.limit', { max: formatRounded(max!, 2) })}`}
                </span>
            </div>
            <Meter
                size="lg"
                color={toned ? UI_TONE_COLOR[tone] : undefined}
                value={value}
                max={max ?? 100}
                marks={mark === undefined ? undefined : [mark]}
                label={label === '' ? t('blocks.meter.label') : label}
                valueText={said}
            />
            {(described || marked !== '') && (
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-text-muted">
                    {described && <span className="min-w-0 wrap-anywhere">{detail}</span>}
                    {marked !== '' && (
                        <span aria-hidden className="ml-auto shrink-0 tabular-nums">
                            {marked}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}

/*
 * What each part is, its value and its share, as a row with a bar against the largest part, or as one bar divided by
 * the values over a legend. A part wears the next color of the chart palette, which has one for each of the six parts
 * the catalog allows, or its tone. The one bar is the list a screen reader hears, with every value in it; the legend
 * repeats it for the eye.
 */
export function PartsRenderer({ node }: UiRendererProps<UiProps<'Parts'>>) {
    const { t } = useTranslation('agent-chat');
    const { unit, layout } = node.props;
    const children = uiChildrenOf(node, 'Part');
    const total = children.reduce((sum, part) => sum + part.props.value, 0);

    const parts = children.map((part, index) => {
        const { value, tone } = part.props;
        const share = formatPercent(total > 0 ? (value / total) * 100 : 0);
        const figure = uiWithUnit(formatRounded(value, 2), unit);
        const name = uiNodeLabel(part);

        return {
            id: part.id,
            name,
            figure,
            share,
            value,
            color: tone === undefined ? `var(--chart-${index + 1})` : UI_TONE_COLOR[tone],
            said: t('blocks.parts.part', { label: name, value: figure, share })
        };
    });

    if (layout !== 'bar') {
        const most = Math.max(...parts.map((part) => part.value));

        return (
            <ul className={clsx(UI_ROWS, 'grid grid-cols-[auto_minmax(3rem,max-content)_minmax(2rem,1fr)_auto_auto]')}>
                {parts.map((part) => (
                    <li key={part.id} className={clsx(UI_ROW, 'col-span-full grid grid-cols-subgrid items-center gap-x-2.5')}>
                        <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: part.color }} />
                        <span className="min-w-0 wrap-break-word text-text">{part.name}</span>
                        <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-track">
                            <span
                                className="block h-full rounded-full"
                                style={{ width: `${most > 0 ? (part.value / most) * 100 : 0}%`, backgroundColor: part.color }}
                            />
                        </span>
                        <span className="text-right text-text tabular-nums">{part.figure}</span>
                        <span className="text-right text-text-muted tabular-nums">{part.share}</span>
                    </li>
                ))}
            </ul>
        );
    }

    return (
        <div className="chat-ui-bleed flex flex-col gap-2.5 px-4 py-3">
            {total > 0 ? (
                <SegmentBar
                    size="sm"
                    label={t('blocks.parts.label')}
                    parts={parts.filter((part) => part.value > 0).map((part) => ({ value: part.value, label: part.said, color: part.color }))}
                />
            ) : (
                <div aria-hidden className="h-1.5 rounded-full bg-track" />
            )}
            <ul aria-hidden={total > 0 || undefined} className="flex flex-wrap gap-x-5 gap-y-1">
                {parts.map((part) => (
                    <li key={part.id} className="flex min-w-0 items-center gap-1.5">
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: part.color }} />
                        <span className="min-w-0 truncate text-text">{part.name}</span>
                        <span className="shrink-0 text-text-muted tabular-nums">
                            {part.figure}, {part.share}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
