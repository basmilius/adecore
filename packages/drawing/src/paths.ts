import type { Point } from '@adecore/utils/geometry';
import { getStroke } from 'perfect-freehand';
// Rough's unbundled modules use extensionless imports; its package entry also runs in Node.
import rough from 'roughjs';
import type { Options } from 'roughjs/bin/core.js';
import type { RoughGenerator } from 'roughjs/bin/generator.js';
import { arrowHead, arrowHeadSize, isFilled } from './geometry.ts';
import type { DrawingElement } from './protocol.ts';
import { NOTE_RADIUS } from './text.ts';

/*
 * What a painter has to do with one path. The colors are not in here: a drawing names palette
 * colors and the painter resolves them against the theme it is drawing in.
 */
export interface ElementPath {
    d: string;
    /* `stroke` outlines in the stroke color, `fill` fills in the fill color, `ink` fills in the stroke color. */
    role: 'stroke' | 'fill' | 'ink';
    strokeWidth: number;
    dash: number[] | null;
}

// Sentinels, not colors: rough hands them back on every path, which is how a path says what it is.
const STROKE = '#000001';
const FILL = '#000002';

let generator: RoughGenerator | undefined;

function drawingGenerator(): RoughGenerator {
    return (generator ??= rough.generator());
}

function dashOf(element: DrawingElement): number[] | null {
    if (element.strokeStyle === 'dashed') {
        return [element.strokeWidth * 4, element.strokeWidth * 4];
    }

    if (element.strokeStyle === 'dotted') {
        return [element.strokeWidth, element.strokeWidth * 3];
    }

    return null;
}

function roughnessOf(element: DrawingElement): Pick<Options, 'roughness' | 'bowing' | 'disableMultiStroke'> {
    switch (element.roughness ?? 1) {
        case 0:
            return { roughness: 0, bowing: 0, disableMultiStroke: true };
        case 2:
            return { roughness: 2.5, bowing: 2 };
        default:
            return { roughness: 1, bowing: 1 };
    }
}

function optionsOf(element: DrawingElement): Options {
    return {
        seed: element.seed + 1,
        stroke: STROKE,
        strokeWidth: element.strokeWidth,
        ...roughnessOf(element),
        ...(isFilled(element)
            ? { fill: FILL, fillStyle: element.fill === 'solid' ? 'solid' : 'hachure', fillWeight: element.strokeWidth / 2, hachureGap: 8 }
            : {})
    };
}

// Rough cannot draw a rounded rectangle by itself.
function roundedRectPath(w: number, h: number, radius: number): string {
    const corner = Math.min(radius, w / 2, h / 2);

    return `M ${corner} 0 L ${w - corner} 0 Q ${w} 0 ${w} ${corner} L ${w} ${h - corner} Q ${w} ${h} ${w - corner} ${h} L ${corner} ${h} Q 0 ${h} 0 ${h - corner} L 0 ${corner} Q 0 0 ${corner} 0 Z`;
}

function round(value: number): number {
    return Math.round(value * 100) / 100;
}

function outlineToPath(outline: readonly (readonly number[])[]): string {
    if (outline.length === 0) {
        return '';
    }

    const first = outline[0]!;
    let path = `M ${round(first[0]!)} ${round(first[1]!)}`;

    for (let i = 1; i < outline.length; i++) {
        const point = outline[i]!;
        path += ` L ${round(point[0]!)} ${round(point[1]!)}`;
    }

    return `${path} Z`;
}

function freehandOutline(element: DrawingElement & { kind: 'freehand' }): string {
    const points: [number, number, number][] = [];
    let simulatePressure = true;

    for (let i = 0; i < element.points.length; i++) {
        const point = element.points[i]!;
        const pressure = point[2];

        if (pressure !== undefined) {
            simulatePressure = false;
        }

        points.push([point[0], point[1], pressure ?? 0.5]);
    }

    const outline = getStroke(points, {
        size: element.strokeWidth * 4 + 2,
        thinning: 0.6,
        smoothing: 0.5,
        streamline: 0.5,
        // A pressure of exactly 0.5 on every point is a mouse; the stroke gets its taper from speed.
        simulatePressure
    });

    return outlineToPath(outline);
}

function linesToPath(segments: readonly [Point, Point][]): string {
    return segments.map(([from, to]) => `M ${from.x} ${from.y} L ${to.x} ${to.y}`).join(' ');
}

const pathCache = new WeakMap<DrawingElement, ElementPath[]>();

function computePathsOfElement(element: DrawingElement): ElementPath[] {
    if (element.kind === 'text') {
        return [];
    }

    // A note is a sheet of paper, not a drawn shape: no wobble, and an edge of its own paper color.
    if (element.kind === 'note') {
        const sheet = roundedRectPath(element.w, element.h, NOTE_RADIUS);

        return [
            { d: sheet, role: 'fill', strokeWidth: 0, dash: null },
            { d: sheet, role: 'stroke', strokeWidth: element.strokeWidth, dash: null }
        ];
    }

    if (element.kind === 'freehand') {
        return [{ d: freehandOutline(element), role: 'ink', strokeWidth: 0, dash: null }];
    }

    const options = optionsOf(element);
    const dash = dashOf(element);
    const generator = drawingGenerator();

    const drawable = (() => {
        switch (element.kind) {
            case 'rect':
                return element.radius
                    ? generator.path(roundedRectPath(element.w, element.h, element.radius), options)
                    : generator.rectangle(0, 0, element.w, element.h, options);
            case 'diamond':
                return generator.polygon(
                    [
                        [element.w / 2, 0],
                        [element.w, element.h / 2],
                        [element.w / 2, element.h],
                        [0, element.h / 2]
                    ],
                    options
                );
            case 'ellipse':
                return generator.ellipse(element.w / 2, element.h / 2, element.w, element.h, options);
            case 'line':
                return generator.linearPath(
                    element.points.map(([x, y]) => [x, y] as [number, number]),
                    options
                );
        }
    })();

    const paths: ElementPath[] = generator.toPaths(drawable).map((path) => ({
        d: path.d,
        role: path.fill === FILL || path.stroke === FILL ? 'fill' : 'stroke',
        strokeWidth: path.strokeWidth,
        dash: path.stroke === STROKE ? dash : null
    }));

    if (element.kind !== 'line') {
        return paths;
    }

    const points = element.points.map(([x, y]) => ({ x, y }));
    const size = arrowHeadSize(element.strokeWidth);

    const heads: [Point, Point][] = [
        ...(element.arrowEnd ? arrowHead(points.at(-1)!, points.at(-2)!, size) : []),
        ...(element.arrowStart ? arrowHead(points[0]!, points[1]!, size) : [])
    ];

    // The head is always solid: a dashed arrow still points at something.
    return heads.length === 0 ? paths : [...paths, { d: linesToPath(heads), role: 'stroke', strokeWidth: element.strokeWidth, dash: null }];
}

/*
 * One element as paths in its own frame: the origin is the element's own (x, y), so the painter
 * translates and turns, and a path can be cached until the element's shape itself changes.
 */
export function pathsOfElement(element: DrawingElement): ElementPath[] {
    const cached = pathCache.get(element);

    if (cached !== undefined) {
        return cached;
    }

    const paths = computePathsOfElement(element);
    pathCache.set(element, paths);

    return paths;
}
