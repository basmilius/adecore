import type { UiProps } from '@adecore/intelligent-ui';
import { formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { uiNodeLabel } from '../node-text';
import { UiHeadContext, type UiRendererProps } from '../render-context';
import { UI_TONE_TEXT } from '../tones';

/* Which bar is which, and the unit both are in. */
export function ShiftsLegend({ props }: { props: UiProps<'Shifts'> }) {
    const { t } = useTranslation('agent-chat');
    const after = props.afterLabel || t('blocks.shifts.after');

    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-text-muted">
            <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 shrink-0 rounded-xs bg-text-faint" />
                {props.beforeLabel || t('blocks.shifts.before')}
            </span>
            <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 shrink-0 rounded-xs bg-accent" />
                {props.unit === undefined || props.unit === '' ? after : `${after}, ${props.unit}`}
            </span>
        </span>
    );
}

/* Values before and after a change. The head of the block has the legend where the pairs are all it shows. */
export function ShiftsRenderer({ node, children }: UiRendererProps<UiProps<'Shifts'>>) {
    const inHead = useContext(UiHeadContext)?.mainId === node.id;

    return (
        <div className="flex flex-col gap-3">
            {!inHead && <ShiftsLegend props={node.props} />}
            <ul className="chat-ui-nodes flex flex-col gap-3.5">{children}</ul>
        </div>
    );
}

/* The longer of the two fills its row, so a pair compares within itself: a list may hold a second next to an hour. */
function Bar({ value, most, className }: { value: number; most: number; className: string }) {
    return (
        <span aria-hidden className="flex h-1.5 min-w-0 grow items-center">
            <span className={clsx('h-full rounded-full', className)} style={{ width: `${most > 0 ? Math.max(0.5, (value / most) * 100) : 0}%` }} />
        </span>
    );
}

export function ShiftRenderer({ node, children }: UiRendererProps<UiProps<'Shift'>>) {
    const { t } = useTranslation('agent-chat');
    const { before, after, detail, change, tone } = node.props;
    const most = Math.max(before, after);
    const label = uiNodeLabel(node);
    const said = t('blocks.shifts.pair', { before: formatRounded(before, 2), after: formatRounded(after, 2) });

    return (
        <li aria-label={[label, said, detail ?? '', change ?? ''].filter((part) => part !== '').join(', ')} className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                <span className="min-w-0 font-medium wrap-break-word text-text">{children}</span>
                {detail !== undefined && detail !== '' && <span className="min-w-0 text-2xs wrap-break-word text-text-muted">{detail}</span>}
                {change !== undefined && change !== '' && <span className={clsx('ml-auto font-medium', UI_TONE_TEXT[tone ?? 'neutral'])}>{change}</span>}
            </div>
            <div className="flex items-center gap-3">
                <Bar value={before} most={most} className="bg-text-faint" />
                <span className="w-14 shrink-0 text-right text-text-muted tabular-nums">{formatRounded(before, 2)}</span>
            </div>
            <div className="flex items-center gap-3">
                <Bar value={after} most={most} className="bg-accent" />
                <span className="w-14 shrink-0 text-right text-text tabular-nums">{formatRounded(after, 2)}</span>
            </div>
        </li>
    );
}
