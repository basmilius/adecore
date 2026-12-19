import clsx from 'clsx';
import type { ComponentProps, CSSProperties } from 'react';

interface Body {
    readonly phase: number;
    readonly radius: number;
}

const PRECESSION: readonly Body[] = [
    { phase: 0, radius: 4.4 },
    { phase: 0.5, radius: 3.3 }
];

const TRIO: readonly Body[] = [
    { phase: 0, radius: 3.3 },
    { phase: 1 / 3, radius: 3.3 },
    { phase: 2 / 3, radius: 3.3 }
];

export interface SpinnerProps extends Omit<ComponentProps<'span'>, 'children'> {
    /* In pixels, on the steps of an icon: 12, 14, 16 or 20. */
    size?: number;

    /* What runs, read by a screen reader. Left out where the words beside it already say so, which hides the spinner as an icon is hidden. */
    label?: string;

    /* `calm` circles three equal bodies at a slower pace on a plane that stays put, for work that may run a long while in plain sight. */
    variant?: 'default' | 'calm';
}

/* Work in progress: bodies that circle each other on a tilted orbit, in the color of the text around them. With reduced motion they stand still. */
export function Spinner({ size = 16, label, variant = 'default', className, style, ref, ...props }: SpinnerProps) {
    const bodies = variant === 'calm' ? TRIO : PRECESSION;

    return (
        <span
            ref={ref}
            role={label === undefined ? undefined : 'img'}
            aria-label={label}
            aria-hidden={label === undefined ? true : undefined}
            {...props}
            className={clsx('spinner', className)}
            data-variant={variant}
            style={{ ...style, '--spinner-size': `${size}px` } as CSSProperties}
        >
            <svg className="spinner-orbit" viewBox="0 0 24 24" fill="currentColor">
                <g className="spinner-plane">
                    {bodies.map((body) => (
                        <circle
                            key={body.phase}
                            className="spinner-body"
                            cx="12"
                            cy="12"
                            r={body.radius}
                            style={{ '--spinner-phase': body.phase } as CSSProperties}
                        />
                    ))}
                </g>
            </svg>
        </span>
    );
}
