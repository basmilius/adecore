import type { UiTone } from '@adecore/intelligent-ui';
import type { PillProps } from '@adecore/ui';
import { CircleAlert, CircleCheck, Info, MessageCircle, TriangleAlert, type LucideIcon } from 'lucide-react';

/* Every tone has an icon of its own, so color is never the only thing that tells two apart. */
export const UI_TONE_ICONS: Readonly<Record<UiTone, LucideIcon>> = {
    neutral: MessageCircle,
    info: Info,
    success: CircleCheck,
    warning: TriangleAlert,
    danger: CircleAlert
};

export const UI_TONE_TEXT: Readonly<Record<UiTone, string>> = {
    neutral: 'text-text-muted',
    info: 'text-status-running',
    success: 'text-positive',
    warning: 'text-status-needs-you',
    danger: 'text-status-error'
};

export const UI_TONE_PILL: Readonly<Record<UiTone, NonNullable<PillProps['tone']>>> = {
    neutral: 'muted',
    info: 'accent',
    success: 'idle',
    warning: 'needsYou',
    danger: 'error'
};

/* The tone at full strength, for the bar beside a Quote. */
export const UI_TONE_FILL: Readonly<Record<UiTone, string>> = {
    neutral: 'bg-border-strong',
    info: 'bg-status-running',
    success: 'bg-positive',
    warning: 'bg-status-needs-you',
    danger: 'bg-status-error'
};

/* The tone as a CSS color, for a shape that takes its color through `style`, such as a part of a bar. */
export const UI_TONE_COLOR: Readonly<Record<UiTone, string>> = {
    neutral: 'var(--text-muted)',
    info: 'var(--status-running)',
    success: 'var(--positive)',
    warning: 'var(--status-needs-you)',
    danger: 'var(--status-error)'
};
