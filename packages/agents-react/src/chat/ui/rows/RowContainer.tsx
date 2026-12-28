import clsx from 'clsx';
import type { ReactNode, Ref } from 'react';
import { useChatHost } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { rowPosition, rowRhythm, saidToChat } from './row-rhythm';

interface RowContainerProps {
    row: TimelineRow;
    previous: TimelineRow | null;
    index: number;
    top: number;
    ref?: Ref<HTMLDivElement>;
    children: ReactNode;
}

export function RowContainer({ row, previous, index, top, ref, children }: RowContainerProps) {
    const wide = row.kind === 'visual' && row.visual.layout === 'wide';
    const hostSpeaks = useChatHost().saidBy !== undefined;

    return (
        <div
            data-index={index}
            data-item-id={row.id}
            ref={ref}
            className={clsx(
                'absolute inset-x-0 top-0 mx-auto w-full',
                wide ? 'chat-wide-content' : 'chat-column-content',
                rowRhythm(row, previous, hostSpeaks),
                // Turn gaps belong inside the measurement used by the virtualizer.
                (saidToChat(row, hostSpeaks) || row.kind === 'turn-start') && index > 0 && 'pt-(--chat-turn-gap)',
                // Every row is a stacking context of its own, so the next one would lie over the actions that float below this one.
                row.kind === 'assistant' && 'focus-within:z-10 hover:z-10'
            )}
            style={rowPosition(row.kind, top)}
        >
            {children}
        </div>
    );
}
