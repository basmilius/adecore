interface Box {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

/* How far the card stays from the edge of the window. */
export const FLYOUT_MARGIN = 12;

interface AnchorRect extends Box {
    readonly x: number;
    readonly y: number;
    readonly right: number;
    readonly bottom: number;
}

export interface FlyoutAnchor {
    readonly contextElement?: Element;
    getBoundingClientRect(): AnchorRect;
}

/* Where the card last hung, for as long as it is open. */
export interface FlyoutPlace {
    middle: number | null;
}

/*
 * The line the card hangs from: as wide as the panel, at the middle of the row. The card then stands beside the
 * panel and not beside the row, which is inset in it. A row that left the page keeps its last place, since the
 * list may draw the same row again in the next frame, or none at all.
 */
export function besidePanel(row: Element | null, panel: Element, place: FlyoutPlace): FlyoutAnchor {
    return {
        contextElement: row ?? panel,
        getBoundingClientRect() {
            const edge = panel.getBoundingClientRect();

            if (row?.isConnected) {
                const rect = row.getBoundingClientRect();
                place.middle = rect.top + rect.height / 2;
            }

            const at = place.middle ?? edge.top;

            return { x: edge.left, y: at, left: edge.left, right: edge.right, top: at, bottom: at, width: edge.width, height: 0 };
        }
    };
}
