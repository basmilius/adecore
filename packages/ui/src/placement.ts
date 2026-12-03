import type { PopupPlacement } from './part-props.ts';

/* The positioner props a popup part takes beside its own, so a caller places a popup on the one element it renders. */
const PLACEMENT_KEYS = ['side', 'align', 'sideOffset', 'anchor', 'collisionBoundary', 'collisionPadding'] as const satisfies readonly (keyof PopupPlacement)[];

type PlacementKey = (typeof PLACEMENT_KEYS)[number];

export function splitPlacement<Props extends PopupPlacement>(props: Props): [PopupPlacement, Omit<Props, PlacementKey>] {
    const placement: Record<string, unknown> = {};
    const rest: Record<string, unknown> = { ...(props as Record<string, unknown>) };

    for (const key of PLACEMENT_KEYS) {
        placement[key] = props[key];
        delete rest[key];
    }

    return [placement as PopupPlacement, rest as Omit<Props, PlacementKey>];
}
