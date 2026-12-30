import { parseUiEventTime, type UiProps } from '@adecore/intelligent-ui';
import { Icon, Meter, Spinner, useNow } from '@adecore/ui';
import { formatDuration, formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import {
    Calendar,
    Clock,
    Cloud,
    CloudDrizzle,
    CloudFog,
    CloudLightning,
    CloudRain,
    CloudSnow,
    CloudSun,
    GitCommitHorizontal,
    GitMerge,
    MessageSquare,
    Moon,
    Music,
    Radio,
    Rocket,
    Speaker,
    Sun,
    Tv,
    User,
    Wind,
    type LucideIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { uiCountdown, type UiCountdown } from '../countdown';
import { uiEventTime, uiNodeLabel, uiRunTime } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_ICONS, UI_TONE_TEXT } from '../tones';
import { ProjectChip } from './projects';
import { UI_ROW, UI_ROWS } from './rows';

const MINUTE_MS = 60_000;

const WEATHER_ICONS: Readonly<Record<UiProps<'Weather'>['condition'], LucideIcon>> = {
    clear: Sun,
    partly: CloudSun,
    cloudy: Cloud,
    fog: CloudFog,
    drizzle: CloudDrizzle,
    rain: CloudRain,
    snow: CloudSnow,
    thunder: CloudLightning,
    wind: Wind
};

export function WeatherRenderer({ node, children }: UiRendererProps<UiProps<'Weather'>>) {
    const { t } = useTranslation('agent-chat');
    const { condition, temperature, facts = [] } = node.props;
    const sunny = condition === 'clear' || condition === 'partly';
    const name = t(`blocks.weather.${condition}`);

    return (
        <div className="flex flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-2.5">
                <Icon icon={WEATHER_ICONS[condition]} size={22} className={clsx('shrink-0', sunny ? 'text-status-needs-you' : 'text-text-muted')} />
                <span className="shrink-0 text-lg font-semibold text-text tabular-nums">{formatRounded(temperature, 0)}°</span>
                {uiNodeLabel(node) === '' ? (
                    <span className="min-w-0 text-text">{name}</span>
                ) : (
                    <>
                        <span className="sr-only">{name}</span>
                        <span className="min-w-0 wrap-break-word text-text">{children}</span>
                    </>
                )}
            </div>
            {facts.length > 0 && (
                <ul className="flex flex-wrap gap-x-4 gap-y-0.5 text-text-muted">
                    {facts.map((fact, index) => (
                        <li key={index}>{fact}</li>
                    ))}
                </ul>
            )}
        </div>
    );
}

const PLAYING_ICONS: Readonly<Record<UiProps<'NowPlaying'>['kind'], LucideIcon>> = { music: Music, radio: Radio, video: Tv };

/* What plays, without a control: nothing here could work one. */
export function NowPlayingRenderer({ node }: UiRendererProps<UiProps<'NowPlaying'>>) {
    const { t } = useTranslation('agent-chat');
    const { title, detail, place, kind, paused, position, duration, ends } = node.props;
    const course = position === undefined || duration === undefined ? null : { position: Math.min(position, duration), duration };
    const played = course === null ? '' : formatDuration(course.position * 1000);
    const left = course === null ? '' : t('blocks.playing.left', { time: formatDuration((course.duration - course.position) * 1000) });
    const end = ends || left;
    const lines = [detail ?? '', paused === true ? t('blocks.playing.paused') : ''].filter((part) => part !== '').join(', ');

    return (
        <div className="flex min-w-0 items-center gap-4">
            <span aria-hidden className="grid size-22 shrink-0 place-items-center rounded-lg bg-surface-hover text-text-muted">
                <Icon icon={PLAYING_ICONS[kind]} size={28} />
            </span>
            <div className="min-w-0 grow">
                <div className="line-clamp-2 text-base font-semibold wrap-break-word text-text">{title}</div>
                {lines !== '' && <div className="wrap-break-word text-text-muted">{lines}</div>}
                {place !== undefined && place !== '' && (
                    <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-text-muted">
                        <Icon icon={Speaker} size={12} className="shrink-0" />
                        <span className="min-w-0 wrap-break-word">{place}</span>
                    </div>
                )}
                {course !== null && (
                    <div className="mt-2.5 flex flex-col gap-1">
                        <Meter color="var(--text)" value={course.position} max={course.duration} label={title} valueText={[played, left].join(', ')} />
                        <div aria-hidden={ends === undefined || ends === ''} className="flex justify-between gap-3 text-text-muted tabular-nums">
                            <span>{played}</span>
                            <span className="min-w-0 truncate">{end}</span>
                        </div>
                    </div>
                )}
                {course === null && end !== '' && <div className="mt-1.5 text-text-muted">{end}</div>}
            </div>
        </div>
    );
}

function useLeftText(left: UiCountdown['left']): string {
    const { t } = useTranslation('agent-chat');

    return typeof left === 'string' ? t(`blocks.countdown.${left}`) : t(`blocks.countdown.${left.unit}`, { count: left.count });
}

/* The share of a period that passed, as blocks of about ten minutes or as one bar. */
function Course({ share, blocks, said }: { share: number; blocks: number | null; said: string }) {
    const { t } = useTranslation('agent-chat');
    const label = t('blocks.countdown.course');

    if (blocks === null) {
        return <Meter value={share * 100} max={100} label={label} valueText={said} />;
    }

    const done = Math.floor(share * blocks);

    return (
        <div role="img" aria-label={`${label}: ${said}`} className="grid gap-0.75" style={{ gridTemplateColumns: `repeat(${blocks}, minmax(0, 1fr))` }}>
            {Array.from({ length: blocks }, (_, index) => (
                <span key={index} className={clsx('h-2 rounded-xs', index < done ? 'bg-status-needs-you' : 'bg-track')} />
            ))}
        </div>
    );
}

export function CountdownRenderer({ node, children }: UiRendererProps<UiProps<'Countdown'>>) {
    const { until, from } = node.props;
    const now = useNow(MINUTE_MS);
    const countdown = uiCountdown(until, from, now);
    const left = useLeftText(countdown?.left ?? 'passed');
    const end = uiEventTime(until);

    if (countdown === null) {
        return null;
    }

    const { share, blocks } = countdown;

    return (
        <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 font-medium text-text">{left}</span>
                <time dateTime={until} className="shrink-0 text-text-muted tabular-nums">
                    {end}
                </time>
            </div>
            {share !== null && <Course share={share} blocks={blocks} said={left} />}
            {uiNodeLabel(node) !== '' && <div className="wrap-break-word text-text-muted">{children}</div>}
        </div>
    );
}

export function ScheduleRenderer({ children }: UiRendererProps<UiProps<'Schedule'>>) {
    return <ul className={UI_ROWS}>{children}</ul>;
}

const RUN_TONES: Readonly<Record<UiProps<'Run'>['state'], string>> = {
    planned: 'text-text-muted',
    running: 'text-status-running',
    done: 'text-text-muted',
    failed: 'text-status-error',
    paused: 'text-text-muted'
};

/* A planned run says only its detail, since the whole list is of what is planned. */
export function RunRenderer({ node, children, context }: UiRendererProps<UiProps<'Run'>>) {
    const { t } = useTranslation('agent-chat');
    const { at, state, detail, project: projectId } = node.props;
    const project = projectId === undefined ? null : (context.project?.(projectId) ?? null);
    const time = uiRunTime(at, useNow(MINUTE_MS));
    const described = detail !== undefined && detail !== '';
    const live = context.live !== undefined && context.live !== null && context.live.state !== 'refused';

    return (
        <li className={clsx(UI_ROW, 'flex items-baseline gap-3')}>
            {parseUiEventTime(at) === null ? (
                <span className="max-w-28 min-w-12 shrink-0 wrap-break-word text-text-muted">{time}</span>
            ) : (
                <time dateTime={at} className="max-w-28 min-w-12 shrink-0 text-text-muted tabular-nums">
                    {time}
                </time>
            )}
            <span className="min-w-0 grow wrap-break-word text-text">{children}</span>
            <span className="flex max-w-1/2 shrink-0 flex-wrap items-center justify-end gap-x-1.5 text-text-muted">
                {project !== null && <ProjectChip name={project.name} project={project} />}
                {described && <span className="min-w-0 wrap-anywhere">{detail}</span>}
                {state === 'planned' ? (
                    <span className="sr-only">{t('blocks.run.planned')}</span>
                ) : (
                    <span className={clsx('flex items-center gap-1.5', RUN_TONES[state])}>
                        {state === 'running' && live && <Spinner size={12} />}
                        {t(`blocks.run.${state}`)}
                    </span>
                )}
            </span>
        </li>
    );
}

export function LinesRenderer({ children }: UiRendererProps<UiProps<'Lines'>>) {
    return <ul className={UI_ROWS}>{children}</ul>;
}

const LINE_ICONS: Readonly<Record<NonNullable<UiProps<'Line'>['icon']>, LucideIcon>> = {
    calendar: Calendar,
    clock: Clock,
    commit: GitCommitHorizontal,
    merge: GitMerge,
    message: MessageSquare,
    moon: Moon,
    person: User,
    release: Rocket,
    sun: Sun
};

export function LineRenderer({ node, children }: UiRendererProps<UiProps<'Line'>>) {
    const { t } = useTranslation('agent-chat');
    const { icon, tone = 'neutral' } = node.props;

    return (
        <li className={clsx(UI_ROW, 'flex items-start gap-2.5')}>
            <span className={clsx('flex h-lh shrink-0 items-center', UI_TONE_TEXT[tone])}>
                <Icon icon={icon === undefined ? UI_TONE_ICONS[tone] : LINE_ICONS[icon]} size={16} />
            </span>
            <span className="min-w-0 wrap-break-word text-text">
                {tone !== 'neutral' && tone !== 'info' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}: </span>}
                {children}
            </span>
        </li>
    );
}
