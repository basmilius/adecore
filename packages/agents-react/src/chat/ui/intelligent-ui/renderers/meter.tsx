import type { UiProps } from '@adecore/intelligent-ui';
import { Icon, Meter, SegmentBar } from '@adecore/ui';
import { formatPercent, formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { uiChildrenOf, uiNodeLabel, uiWithUnit } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_COLOR, UI_TONE_ICONS, UI_TONE_TEXT } from '../tones';

/*
 * A value against its limit, unlike Progress no word on work that runs. The tone colors the reading and
 * gives it the tone's icon; the bar stays the accent. Without a max the value stands alone, as a
 * percentage would.
 */
export function MeterRenderer({ node, children }: UiRendererProps<UiProps<'Meter'>>) {
    const { t } = useTranslation('agent-chat');
    const { value, max, mark, unit, tone, detail } = node.props;
    const figure = uiWithUnit(formatRounded(value, 2), unit);
    const limit = max === undefined ? null : uiWithUnit(formatRounded(max, 2), unit);
    const toned = tone !== undefined && tone !== 'neutral';
    const described = detail !== undefined && detail !== '';
    const label = uiNodeLabel(node);

    const said = [
        limit === null ? figure : t('blocks.meter.reading', { value: figure, max: limit }),
        mark === undefined ? '' : t('blocks.meter.mark', { mark: uiWithUnit(formatRounded(mark, 2), unit) }),
        toned ? t(`blocks.event.tone.${tone}`) : ''
    ]
        .filter((part) => part !== '')
        .join(', ');

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 wrap-break-word text-text">{children}</span>
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-text-muted">
                    {/* The meter under it says the same to a screen reader, with the mark and the tone in words. */}
                    <span aria-hidden className={clsx('flex shrink-0 items-baseline gap-1 tabular-nums', toned && UI_TONE_TEXT[tone])}>
                        {toned && <Icon icon={UI_TONE_ICONS[tone]} size={12} className="self-center" />}
                        {/* The unit once is enough where both numbers have it. */}
                        <span>
                            {limit === null ? figure : t('blocks.meter.reading', { value: formatRounded(value, 2), max: limit })}
                            {described && ','}
                        </span>
                    </span>
                    {described && <span className="min-w-0 wrap-anywhere">{detail}</span>}
                </span>
            </div>
            <Meter
                value={value}
                max={max ?? 100}
                marks={mark === undefined ? undefined : [mark]}
                label={label === '' ? t('blocks.meter.label') : label}
                valueText={said}
            />
        </div>
    );
}

/*
 * One bar divided by the values of its parts, and under it what each part is, its value and its share. A part
 * wears the next color of the chart palette, which has one for each of the six parts the catalog allows,
 * or its tone. The bar is the list a screen reader hears, with every value in it; the legend repeats it
 * for the eye.
 */
export function PartsRenderer({ node }: UiRendererProps<UiProps<'Parts'>>) {
    const { t } = useTranslation('agent-chat');
    const { unit } = node.props;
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

    return (
        <div className="flex flex-col gap-2.5">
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
                        <span className="size-2 shrink-0 rounded-xs" style={{ backgroundColor: part.color }} />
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
