import { parseUiEventTime, type UiProps, type UiTone } from '@adecore/intelligent-ui';
import { Icon, Meter, Pill, Spinner } from '@adecore/ui';
import { formatNumber, formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { Circle, CircleAlert, CircleCheck, CircleDot, CircleMinus, CircleX, Info, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { uiEventTime, uiNodeLabel } from '../node-text';
import { UiHeadContext, type UiRenderContext, type UiRendererProps } from '../render-context';
import { UI_TONE_ICONS, UI_TONE_PILL, UI_TONE_TEXT } from '../tones';

type StepState = UiProps<'Step'>['state'];

const STEP_ICONS: Readonly<Record<Exclude<StepState, 'running'>, LucideIcon>> = {
    done: CircleCheck,
    pending: Circle,
    failed: CircleX,
    skipped: CircleMinus
};

const STEP_TONES: Readonly<Record<StepState, string>> = {
    done: 'text-text-muted',
    running: 'text-accent',
    pending: 'text-text-faint',
    failed: 'text-status-error',
    skipped: 'text-text-faint'
};

/* A badge longer than this reads as a sentence, which a tag cannot wrap. */
const BADGE_AS_TAG = 24;

/* Whether the block still changes: while it streams, or while it reads live data. Only then does anything spin. */
function isLive(context: UiRenderContext): boolean {
    return context.phase === 'streaming' || (context.live !== undefined && context.live !== null && context.live.state !== 'refused');
}

/* The icon of a Summary that says how something went. Good news stays gray, as it does in the thread; the badge carries its color. */
const SUMMARY_ICONS: Partial<Record<UiTone, LucideIcon>> = { success: CircleCheck, warning: TriangleAlert, danger: CircleX };

const SUMMARY_TONES: Partial<Record<UiTone, string>> = { warning: 'text-status-needs-you', danger: 'text-status-error' };

/*
 * The head of its card: the icon, the title and a short badge at the end of the line. A badge too long for a tag
 * stands under the title, as the detail does. A Summary further down is a subheading without an icon.
 */
export function SummaryRenderer({ node, children }: UiRendererProps<UiProps<'Summary'>>) {
    const { t } = useTranslation('agent-chat');
    const context = useContext(UiHeadContext);
    const heads = context === undefined || context.summaryId === node.id;
    const { tone, badge, detail } = node.props;
    const badged = badge !== undefined && badge !== '';
    const tagged = badged && badge.length <= BADGE_AS_TAG;
    const icon = (tone === undefined ? undefined : SUMMARY_ICONS[tone]) ?? context?.icon ?? Info;

    const body = (
        <>
            {heads && <Icon icon={icon} size={14} className={clsx('mt-0.75 shrink-0', (tone && SUMMARY_TONES[tone]) ?? 'text-text-muted')} />}
            <div className="flex min-w-0 grow basis-0 flex-col gap-0.5">
                <div className="font-medium wrap-break-word text-text">
                    {tone !== undefined && tone !== 'neutral' && tone !== 'info' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}: </span>}
                    {children}
                </div>
                {detail !== undefined && detail !== '' && <p className="text-2xs wrap-break-word text-text-muted">{detail}</p>}
                {badged && !tagged && <p className={clsx('text-2xs font-medium wrap-anywhere', UI_TONE_TEXT[tone ?? 'neutral'])}>{badge}</p>}
            </div>
            {tagged && (
                <Pill shape="tag" size="sm" tone={UI_TONE_PILL[tone ?? 'neutral']} className="shrink-0">
                    {badge}
                </Pill>
            )}
        </>
    );

    return heads && context !== undefined ? body : <div className="flex min-w-0 items-start gap-2.5">{body}</div>;
}

const CALLOUT_ICONS: Readonly<Record<UiTone, LucideIcon>> = {
    neutral: Info,
    info: Info,
    success: CircleCheck,
    warning: TriangleAlert,
    danger: CircleAlert
};

/* A remark beside its icon, which is all that wears the tone. The title runs into the words, as the first of them. */
export function CalloutRenderer({ node, children }: UiRendererProps<UiProps<'Callout'>>) {
    const { t } = useTranslation('agent-chat');
    const { tone, title } = node.props;

    return (
        <div className="flex min-w-0 items-start gap-2.5">
            {/* As tall as a line of whatever text it stands beside, so it sits in the middle of the first one. */}
            <span className={clsx('flex h-lh shrink-0 items-center', UI_TONE_TEXT[tone])}>
                <Icon icon={CALLOUT_ICONS[tone]} size={14} />
            </span>
            <div className="min-w-0 wrap-break-word text-text">
                {tone !== 'neutral' && tone !== 'info' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}: </span>}
                {title !== undefined && title !== '' && <span className="font-medium">{/[.!?:]$/.test(title) ? title : `${title}.`} </span>}
                {children}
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

/*
 * Without a value there is no telling how far it is: a spinner and the words while the block is live. Without a max
 * the value is a percentage. The tone colors the reading and gives it the tone's icon; the bar stays the accent.
 */
export function ProgressRenderer({ node, children, context }: UiRendererProps<UiProps<'Progress'>>) {
    const { t } = useTranslation('agent-chat');
    const { value, max, tone, detail } = node.props;
    const limit = max ?? 100;
    const toned = tone !== undefined && tone !== 'neutral';
    const label = uiNodeLabel(node);
    const described = detail !== undefined && detail !== '';

    if (value === undefined) {
        return (
            <div className="flex min-w-0 items-start gap-2.5">
                <span className={clsx('flex h-lh w-3.5 shrink-0 items-center', toned && UI_TONE_TEXT[tone])}>
                    {isLive(context) ? <Spinner size={12} /> : <Icon icon={toned ? UI_TONE_ICONS[tone] : CircleDot} size={14} />}
                </span>
                <div className="flex min-w-0 flex-col">
                    <span className="wrap-break-word text-text">{children}</span>
                    {described && <span className="text-2xs wrap-anywhere text-text-muted">{detail}</span>}
                </div>
            </div>
        );
    }

    const reading = limit === 100 ? formatPercent(value) : t('blocks.progress.of', { value: formatNumber(value), max: formatNumber(limit) });
    const said = [reading, toned ? t(`blocks.event.tone.${tone}`) : ''].filter((part) => part !== '').join(', ');

    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 wrap-break-word text-text">{children}</span>
                {/* The meter under it says the same to a screen reader, with the tone in words. */}
                <span aria-hidden className={clsx('flex shrink-0 items-baseline gap-1 tabular-nums', toned ? UI_TONE_TEXT[tone] : 'text-text-muted')}>
                    {toned && <Icon icon={UI_TONE_ICONS[tone]} size={12} className="self-center" />}
                    {reading}
                </span>
            </div>
            <Meter value={value} max={limit} label={label === '' ? t('blocks.progress.label') : label} valueText={said} />
            {described && <p className="text-2xs wrap-anywhere text-text-muted">{detail}</p>}
        </div>
    );
}

export function StepsRenderer({ children }: UiRendererProps<UiProps<'Steps'>>) {
    return <ol className="chat-ui-nodes flex flex-col gap-1.5">{children}</ol>;
}

/*
 * The state as an icon, the label, and the detail at the end of the line. Only a step that went another way than
 * planned, or is where the work is, says its state in sight; every other one says it to a screen reader. A running
 * step spins only while the block is live; in a quiet block it is a still dot.
 */
export function StepRenderer({ node, children, context }: UiRendererProps<UiProps<'Step'>>) {
    const { t } = useTranslation('agent-chat');
    const { state, detail, until } = node.props;
    const described = detail !== undefined && detail !== '';
    const said = !described && (state === 'failed' || state === 'skipped' || state === 'running');

    return (
        <li className="flex min-w-0 items-start gap-2.5">
            <span className={clsx('mt-0.5 grid size-4 shrink-0 place-items-center', STEP_TONES[state])}>
                {state === 'running' ? (
                    isLive(context) ? (
                        <Spinner size={14} />
                    ) : (
                        <Icon icon={CircleDot} size={14} />
                    )
                ) : (
                    <Icon icon={STEP_ICONS[state]} size={14} />
                )}
            </span>
            <span className="flex min-w-0 grow flex-col">
                <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                    <span
                        className={clsx(
                            'max-w-full min-w-0 wrap-break-word',
                            state === 'running' ? 'font-medium text-text' : state === 'failed' ? 'text-text' : 'text-text-muted'
                        )}
                    >
                        {children}
                    </span>
                    {described && <span className="max-w-full text-2xs wrap-anywhere text-text-muted tabular-nums">{detail}</span>}
                    <span className={said ? 'text-2xs text-text-muted' : 'sr-only'}>{t(`blocks.step.${state}`)}</span>
                </span>
                {until !== undefined && until !== '' && <span className="text-2xs wrap-break-word text-text-muted">{t('blocks.step.until', { until })}</span>}
            </span>
        </li>
    );
}

export function TimelineRenderer({ children }: UiRendererProps<UiProps<'Timeline'>>) {
    return <ol className="chat-ui-nodes flex flex-col gap-1.5">{children}</ol>;
}

/* The time, a dot in the tone, the title, and the detail at the end of the line or under the title once it does not fit. */
export function EventRenderer({ node, children }: UiRendererProps<UiProps<'Event'>>) {
    const { t } = useTranslation('agent-chat');
    const { at, detail } = node.props;
    const tone = node.props.tone ?? 'neutral';
    const time = uiEventTime(at);
    // A neutral dot says nothing the title does not, and a detail is part of what the row says.
    const label = [time, uiNodeLabel(node), tone === 'neutral' ? '' : t(`blocks.event.tone.${tone}`), detail ?? ''].filter((part) => part !== '').join(', ');
    const clock = 'min-w-10 max-w-28 shrink-0 text-text-muted tabular-nums';

    return (
        <li aria-label={label} className="flex min-w-0 items-start gap-3">
            {/* A time nobody could read stays as written and is no `dateTime` for a machine to read. */}
            {parseUiEventTime(at) === null ? (
                <span className={clsx(clock, 'wrap-anywhere')}>{time}</span>
            ) : (
                <time dateTime={at} className={clock}>
                    {time}
                </time>
            )}
            <span aria-hidden className="flex h-lh shrink-0 items-center">
                <span className={clsx('size-2 rounded-full bg-current', tone === 'neutral' ? 'text-text-faint' : UI_TONE_TEXT[tone])} />
            </span>
            <div className="flex min-w-0 grow flex-wrap items-baseline justify-between gap-x-3">
                <div className="max-w-full min-w-0 wrap-break-word text-text">{children}</div>
                {detail !== undefined && detail !== '' && <div className="max-w-full wrap-anywhere text-text-muted">{detail}</div>}
            </div>
        </li>
    );
}
