import { centerOf, rotatePoint, type Point } from '@adecore/utils/geometry';
import { gapToShape } from './geometry.ts';
import type { DrawingElement } from './protocol.ts';

/* Two texts within this many units of each other are on the same line and read left to right. */
const ROW_TOLERANCE = 24;

/* How far an arrow may end from the center of a shape or a text, or from its edge, and still point at it. */
const LABEL_REACH = 48;

function labelOf(element: DrawingElement): string | null {
    return element.kind === 'text' || element.kind === 'note' ? element.text.trim() || null : null;
}

interface LabelCandidate {
    element: Exclude<DrawingElement, { kind: 'line' | 'freehand' }>;
    center: Point;
    label?: string | null;
}

function candidatesOf(elements: readonly DrawingElement[]): LabelCandidate[] {
    return elements.filter((element) => element.kind !== 'line' && element.kind !== 'freehand').map((element) => ({ element, center: centerOf(element) }));
}

/* A shape says what it is by the text inside it, which is how a box on a diagram is named. */
function labelInside(element: LabelCandidate['element'], candidates: readonly LabelCandidate[]): string | null {
    for (const candidate of candidates) {
        if (candidate.element.kind !== 'text' || candidate.element.id === element.id) {
            continue;
        }

        if (gapToShape(element, candidate.center) === 0) {
            const label = labelOf(candidate.element);

            if (label) {
                return label;
            }
        }
    }

    return null;
}

/* What an arrow points at: the text at that end, or the shape there and the text it holds. */
function labelAt(point: Point, candidates: readonly LabelCandidate[], arrowId: string): string | null {
    let best: { label: string; gap: number; distance: number } | null = null;

    for (const candidate of candidates) {
        const { element, center } = candidate;

        if (element.id === arrowId) {
            continue;
        }

        const distance = Math.hypot(center.x - point.x, center.y - point.y);
        const gap = distance <= LABEL_REACH ? 0 : gapToShape(element, point);

        if (gap > LABEL_REACH) {
            continue;
        }

        // Many arrows can meet the same box. A missing label is also worth remembering.
        if (candidate.label === undefined) {
            candidate.label = labelOf(element) ?? labelInside(element, candidates);
        }

        // The gap comes first, so a small neighbor within reach never takes an arrow that touches a wide box.
        if (candidate.label && (!best || gap < best.gap || (gap === best.gap && distance < best.distance))) {
            best = { label: candidate.label, gap, distance };
        }
    }

    return best?.label ?? null;
}

/*
 * A drawing as lines an agent can read: the texts top to bottom and left to right, then every
 * arrow as the two things it connects.
 */
export function readingOrder(elements: readonly DrawingElement[]): string[] {
    // A row is measured from its top text, so a staircase of texts cannot chain into one long line.
    const rows: DrawingElement[][] = [];
    const labeled = elements.filter((element) => labelOf(element) !== null).sort((left, right) => left.y - right.y || left.x - right.x);

    for (const element of labeled) {
        const row = rows.at(-1);

        if (row && element.y - row[0]!.y <= ROW_TOLERANCE) {
            row.push(element);
        } else {
            rows.push([element]);
        }
    }

    const texts = rows.flatMap((row) => row.sort((left, right) => left.x - right.x || left.y - right.y)).map((element) => labelOf(element)!);

    const arrows: string[] = [];
    let candidates: LabelCandidate[] | undefined;

    for (const element of elements) {
        if (element.kind !== 'line' || (!element.arrowEnd && !element.arrowStart)) {
            continue;
        }

        candidates ??= candidatesOf(elements);
        const center = centerOf(element);
        const endpoint = ([x, y]: [number, number]) => rotatePoint({ x: element.x + x, y: element.y + y }, center, element.angle ?? 0);
        const from = labelAt(endpoint(element.points[0]!), candidates, element.id);
        const to = labelAt(endpoint(element.points.at(-1)!), candidates, element.id);

        if (!from || !to || from === to) {
            continue;
        }

        // An arrow that only has a head at its start reads the other way around.
        arrows.push(element.arrowEnd ? `${from} -> ${to}` : `${to} -> ${from}`);
    }

    return [...texts, ...arrows];
}
