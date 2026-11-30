import clsx from 'clsx';
import { useContext, type Ref } from 'react';
import { useWindowControlsInset, WindowControlsOffsetContext } from './window-controls.ts';

export interface WindowControlsSpacerProps {
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

/*
 * A box as wide as the window's own controls, such as the traffic lights, at the start of a header. Nothing where there are none.
 * Beside a workspace's left rail it keeps only what the controls need past the rail.
 */
export function WindowControlsSpacer({ className, ref }: WindowControlsSpacerProps) {
    const inset = useWindowControlsInset();
    const offset = useContext(WindowControlsOffsetContext);

    if (inset === undefined || inset <= offset) {
        return null;
    }

    return <div ref={ref} aria-hidden className={clsx('shrink-0 self-stretch', className)} style={{ width: inset - offset }} />;
}
