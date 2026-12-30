import type { UiProps, UiTone } from '@adecore/intelligent-ui';
import { Icon, Meter, Pill, Spinner } from '@adecore/ui';
import { formatNumber, formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { Circle, CircleAlert, CircleCheck, CircleDot, CircleMinus, CircleX, Info, TriangleAlert, type LucideIcon } from 'lucide-react';
import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { uiChildrenOf, uiNodeLabel } from '../node-text';
import { UiHeadContext, type UiRenderContext, type UiRendererProps } from '../render-context';
import { UI_TONE_COLOR, UI_TONE_ICONS, UI_TONE_PILL, UI_TONE_TEXT } from '../tones';

type StepState = UiProps<'Step'>['state'];

const STEP_ICONS: Readonly<Record<Exclude<StepState, 'running'>, LucideIcon>> = {
    done: CircleCheck,
    pending: Circle,
    failed: CircleX,
    skipped: CircleMinus
};

const STEP_TONES: Readonly<Record<StepState, string>> = {
    done: 'text-positive',
    running: 'text-status-running',
    pending: 'text-text-faint',
    failed: 'text-status-error',
    skipped: 'text-text-faint'
};

/* A badge longer than this reads as a sentence, which is no head at its size. */
const BADGE_AS_HEAD = 32;

/* Whether the block still changes: while it streams, or while it reads live data. Only then does anything spin. */
function isLive(context: UiRenderContext): boolean {
    return context.phase === 'streaming' || (context.live !== undefined && context.live !== null && context.live.state !== 'refused');
}

/*
 * The head of its card. A badge says how it stands, large and in its tone, and the sentence explains it; without
 * one the sentence is the head.
 */
export function SummaryRenderer({ node, children }: UiRendererProps<UiProps<'Summary'>>) {
    const { t } = useTranslation('agent-chat');
    const context = useContext(UiHeadContext);
    const { tone, badge, detail } = node.props;
    const badged = badge !== undefined && badge !== '';
    const said = tone !== undefined && tone !== 'neutral' && tone !== 'info' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}: </span>;

    return (
        <div className="min-w-0 grow basis-0">
            {badged && (
                <div
                    className={clsx(
                        'mb-1 font-semibold wrap-anywhere',
                        badge.length <= BADGE_AS_HEAD ? 'text-lg leading-tight' : 'text-sm',
                        tone === undefined || tone === 'neutral' ? 'text-text' : UI_TONE_TEXT[tone]
                    )}
                >
                    {said}
                    {badge}
                </div>
            )}
            <div className={clsx('text-sm wrap-break-word text-text', !badged && context?.bare !== true && 'font-semibold')}>
                {!badged && said}
                {children}
            </div>
            {detail !== undefined && detail !== '' && <p className="mt-0.5 wrap-break-word text-text-muted">{detail}</p>}
        </div>
    );
}

const CALLOUT_ICONS: Readonly<Record<UiTone, LucideIcon>> = {
    neutral: Info,
    info: Info,
    success: CircleCheck,
    warning: TriangleAlert,
    danger: CircleAlert
};

/* What to notice in the color of its tone behind the icon, and under it why. Without a title the words stand beside the icon. */
export function CalloutRenderer({ node, children }: UiRendererProps<UiProps<'Callout'>>) {
    const { t } = useTranslation('agent-chat');
    const { tone, title } = node.props;
    const titled = title !== undefined && title !== '';
    const said = tone !== 'neutral' && tone !== 'info' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}: </span>;

    return (
        <div className={clsx('flex min-w-0 items-start gap-2', titled ? 'text-base' : 'text-sm')}>
            <span className={clsx('flex h-lh shrink-0 items-center', UI_TONE_TEXT[tone])}>
                <Icon icon={CALLOUT_ICONS[tone]} size={16} />
            </span>
            <div className="min-w-0 wrap-break-word text-text">
                {said}
                {titled && <div className={clsx('font-semibold', tone === 'neutral' ? 'text-text' : UI_TONE_TEXT[tone])}>{title}</div>}
                <div className={clsx(titled && 'mt-0.5 text-sm')}>{children}</div>
            </div>
        </div>
    );
}

export function TagRenderer({ node, children }: UiRendererProps<UiProps<'Tag'>>) {
    const { tone } = node.props;

    return (
        <Pill shape="tag" size="sm" tone={tone === undefined ? 'muted' : UI_TONE_PILL[tone]}>
            {children}
        </Pill>
    );
}

/* Segments a person can still count. */
const SEGMENTS_UP_TO = 20;

/* The share as segments, each one step of the whole while there are few enough. */
function Segments({ share, count, color, ...meter }: { share: number; count: number; color: string; label: string; valueText: string }) {
    const done = Math.round(Math.min(1, share) * count);

    return (
        <div
            role="meter"
            aria-label={meter.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, share * 100)}
            aria-valuetext={meter.valueText}
            className="grid gap-0.75"
            style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
        >
            {Array.from({ length: count }, (_, index) => (
                <span key={index} className="h-2 rounded-xs bg-track" style={{ backgroundColor: index < done ? color : undefined }} />
            ))}
        </div>
    );
}

/*
 * The count leads over a thin bar, or segments show the share. Without a value there is no telling how far it is: a
 * spinner and the words while the block is live. Without a max the value is a percentage.
 */
export function ProgressRenderer({ node, children, context }: UiRendererProps<UiProps<'Progress'>>) {
    const { t } = useTranslation('agent-chat');
    const { value, max, tone, detail, layout } = node.props;
    const limit = max ?? 100;
    const toned = tone !== undefined && tone !== 'neutral';
    const label = uiNodeLabel(node);
    const described = detail !== undefined && detail !== '';

    if (value === undefined) {
        const live = isLive(context);

        return (
            <div className="flex min-w-0 items-start gap-2.5">
                <span className={clsx('flex h-lh shrink-0 items-center', toned ? UI_TONE_TEXT[tone] : live && 'text-status-running')}>
                    {live ? <Spinner size={16} /> : <Icon icon={toned ? UI_TONE_ICONS[tone] : CircleDot} size={16} />}
                </span>
                <div className="flex min-w-0 grow flex-col">
                    <span className="wrap-break-word text-text">{children}</span>
                    {described && <span className="wrap-anywhere text-text-muted">{detail}</span>}
                </div>
                {live && <span className="shrink-0 text-text-muted">{t('blocks.step.running')}</span>}
            </div>
        );
    }

    const segmented = layout === 'segments';
    const percent = formatPercent((value / limit) * 100);
    const reading = limit === 100 ? percent : t('blocks.progress.of', { value: formatNumber(value), max: formatNumber(limit) });

    const bar = {
        label: label === '' ? t('blocks.progress.label') : label,
        valueText: [reading, toned ? t(`blocks.event.tone.${tone}`) : ''].filter((part) => part !== '').join(', '),
        color: toned ? UI_TONE_COLOR[tone] : 'var(--accent)'
    };

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 wrap-break-word text-text">{children}</span>
                {/* The meter under it says the same to a screen reader, with the tone in words. */}
                <span aria-hidden className="shrink-0 text-text-muted tabular-nums">
                    {segmented ? (
                        <span className="text-text">{percent}</span>
                    ) : (
                        <>
                            <span className={clsx('text-base font-semibold', toned ? UI_TONE_TEXT[tone] : 'text-text')}>
                                {limit === 100 ? percent : formatNumber(value)}
                            </span>
                            {limit !== 100 && ` / ${formatNumber(limit)}`}
                        </>
                    )}
                </span>
            </div>
            {segmented ? (
                <Segments {...bar} share={value / limit} count={Number.isInteger(limit) ? Math.min(limit, SEGMENTS_UP_TO) : SEGMENTS_UP_TO} />
            ) : (
                <Meter {...bar} size="sm" value={value} max={limit} />
            )}
            {described && <p className="wrap-anywhere text-text-muted">{detail}</p>}
        </div>
    );
}

/* The last step, which has no rail under it. */
const LastStepContext = createContext<string | undefined>(undefined);

/* How many are done, and the steps on one rail. */
export function StepsRenderer({ node, children }: UiRendererProps<UiProps<'Steps'>>) {
    const { t } = useTranslation('agent-chat');
    const steps = uiChildrenOf(node, 'Step');
    const done = steps.filter((step) => step.props.state === 'done').length;

    return (
        <div>
            <p className="mb-2 text-text-muted tabular-nums">{t('blocks.step.count', { done: formatNumber(done), total: formatNumber(steps.length) })}</p>
            <LastStepContext value={steps.at(-1)?.id}>
                <ol className="chat-ui-nodes flex flex-col">{children}</ol>
            </LastStepContext>
        </div>
    );
}

/*
 * The state as an icon on the rail, the label, and under it the detail and what makes the step done. A step that
 * failed, was skipped or runs without a word on it says its state in sight; every other one says it to a screen
 * reader. A running step spins only while the block is live; in a quiet block it is a still dot.
 */
export function StepRenderer({ node, children, context }: UiRendererProps<UiProps<'Step'>>) {
    const { t } = useTranslation('agent-chat');
    const last = useContext(LastStepContext) === node.id;
    const { state, detail, until } = node.props;
    const described = detail !== undefined && detail !== '';
    const said = state === 'skipped' || (!described && (state === 'failed' || state === 'running'));

    return (
        <li className="flex min-w-0 gap-2.5">
            <span className="flex shrink-0 flex-col items-center">
                <span className={clsx('flex h-lh items-center', STEP_TONES[state])}>
                    {state !== 'running' ? (
                        <Icon icon={STEP_ICONS[state]} size={16} />
                    ) : isLive(context) ? (
                        <Spinner size={16} />
                    ) : (
                        <Icon icon={CircleDot} size={16} />
                    )}
                </span>
                {!last && <span aria-hidden className={clsx('w-0.5 grow', state === 'done' ? 'bg-positive' : 'bg-border-soft')} />}
            </span>
            <span className={clsx('flex min-w-0 grow flex-col', !last && 'pb-2.5')}>
                <span className={clsx('wrap-break-word', state === 'skipped' ? 'text-text-muted line-through' : 'text-text')}>{children}</span>
                <span className={clsx(!said && 'sr-only', state === 'failed' ? 'text-status-error' : 'text-text-muted')}>{t(`blocks.step.${state}`)}</span>
                {described && <span className={clsx('wrap-anywhere', state === 'failed' ? 'text-status-error' : 'text-text-muted')}>{detail}</span>}
                {until !== undefined && until !== '' && <span className="wrap-break-word text-text-muted">{t('blocks.step.until', { until })}</span>}
            </span>
        </li>
    );
}
