import type { UsageWindow } from '@adecore/agent-contracts';
import clsx from 'clsx';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { ringWindows } from './limit-groups';

const RING_RADII = [8.75, 5.25, 1.75];

function strokeToneOf(used: number): string {
    return used >= 0.9 ? 'stroke-status-error' : used >= 0.7 ? 'stroke-status-needs-you' : 'stroke-text';
}

/* A ring per window, what an account keeps of its bars where there is no room for them. The largest is the first window. */
export function WindowRings({ windows, empty = false, className }: { windows: readonly UsageWindow[]; empty?: boolean; className?: string }) {
    const { t } = useTranslation('agent-usage');
    const rings = ringWindows(windows);
    const label = rings.map((window) => t('limits.bar', { window: window.label, percent: Math.round(window.used * 100) })).join(', ');

    return (
        <svg
            viewBox="0 0 20 20"
            width="20"
            height="20"
            fill="none"
            strokeWidth="2.5"
            role={empty ? undefined : 'img'}
            aria-hidden={empty ? true : undefined}
            aria-label={empty ? undefined : label}
            className={clsx('shrink-0', empty && 'opacity-50', className)}
        >
            {rings.map((window, index) => {
                const radius = RING_RADII[index] ?? 0;
                const circumference = 2 * Math.PI * radius;

                return (
                    <Fragment key={window.id}>
                        <circle cx="10" cy="10" r={radius} className="stroke-track" />
                        {!empty && (
                            <circle
                                cx="10"
                                cy="10"
                                r={radius}
                                strokeDasharray={`${Math.min(1, window.used) * circumference} ${circumference}`}
                                transform="rotate(-90 10 10)"
                                className={strokeToneOf(window.used)}
                            />
                        )}
                    </Fragment>
                );
            })}
        </svg>
    );
}
