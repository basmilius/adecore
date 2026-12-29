import { Button, Icon, Surface } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import { Quote, TextQuote } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { selectedAnswerQuote, type AnswerSelection, type QuoteTaker } from './quote-selection';

const GAP_PX = 6;
const EDGE_PX = 8;

interface Offer extends AnswerSelection {
    x: number;
    y: number;
    /* How wide the frame is that the offer stays inside. */
    width: number;
}

/* The last line the range covers. A triple-click ends on an empty rect at the start of the next row. */
function lastLineOf(range: Range): DOMRect | null {
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);

    return rects.at(-1) ?? null;
}

/*
 * What a selection in an answer can become in the composer: a quote, and with several items of a list
 * in it a reply per point. It shows once the pointer is up: quoting on the selection alone grew the
 * composer mid-drag and moved the thread under the pointer.
 */
export function QuoteButton({
    thread,
    frame,
    taker
}: {
    thread: RefObject<HTMLElement | null>;
    frame: RefObject<HTMLElement | null>;
    taker: RefObject<QuoteTaker | null>;
}) {
    const { t } = useTranslation('agent-chat');
    const [offer, setOffer] = useState<Offer | null>(null);
    const [width, setWidth] = useState(0);
    const surfaceRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        setWidth(surfaceRef.current?.offsetWidth ?? 0);
    }, [offer]);

    useEffect(() => {
        let pressed = false;

        const read = (): void => {
            const selection = document.getSelection();
            const quote = taker.current === null ? null : selectedAnswerQuote(selection, thread.current);
            const box = frame.current;
            const line = quote === null || selection === null ? null : lastLineOf(selection.getRangeAt(0));

            if (quote === null || box === null || line === null) {
                setOffer(null);

                return;
            }

            const bounds = box.getBoundingClientRect();
            // The canvas may zoom the cell; the button is placed in the frame's own pixels.
            const zoom = box.offsetWidth > 0 ? bounds.width / box.offsetWidth : 1;
            const y = (line.bottom - bounds.top) / zoom + GAP_PX;
            setOffer({ ...quote, x: (line.right - bounds.left) / zoom, y: Math.round(y), width: box.offsetWidth });
        };

        const press = (): void => {
            pressed = true;
        };

        const release = (): void => {
            pressed = false;
            read();
        };

        const change = (): void => {
            if (pressed) {
                setOffer(null);

                return;
            }

            read();
        };

        document.addEventListener('pointerdown', press, true);
        document.addEventListener('pointerup', release, true);
        // A pan or a native drag ends the press without a pointerup.
        document.addEventListener('pointercancel', release, true);
        document.addEventListener('selectionchange', change);

        return () => {
            document.removeEventListener('pointerdown', press, true);
            document.removeEventListener('pointerup', release, true);
            document.removeEventListener('pointercancel', release, true);
            document.removeEventListener('selectionchange', change);
        };
    }, [thread, frame, taker]);

    if (offer === null) {
        return null;
    }

    const take = (quotes: readonly string[]): void => {
        document.getSelection()?.removeAllRanges();
        taker.current?.(quotes, offer.itemId);
        setOffer(null);
    };

    // By its left edge, on a whole pixel, so the words in it never blur.
    const left = Math.round(Math.max(EDGE_PX, Math.min(offer.x - width / 2, offer.width - width - EDGE_PX)));

    return (
        <Surface
            ref={surfaceRef}
            className="absolute z-10 flex w-max items-center gap-0.5 p-0.5 select-none"
            style={{ left, top: offer.y }}
            // Pressing a button moves the selection, and the selection is what it quotes.
            onMouseDown={(e) => e.preventDefault()}
        >
            <Button size="sm" variant="ghost" onClick={() => take([offer.text])}>
                <Icon icon={Quote} size={12} />
                {t('composer.quote.add')}
            </Button>
            {offer.points.length > 0 && (
                <>
                    <span className="h-4 w-px bg-border" aria-hidden />
                    <Button size="sm" variant="ghost" onClick={() => take(offer.points)}>
                        <Icon icon={TextQuote} size={12} />
                        {t('composer.quote.perPoint')}
                        <span className="text-text-faint tabular-nums">{formatNumber(offer.points.length)}</span>
                    </Button>
                </>
            )}
        </Surface>
    );
}
