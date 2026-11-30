import { createContext } from 'react';
import type { SplitCorners, SplitEdges } from './geometry.ts';

export type WorkspaceLayout = 'standard' | 'roomy';

/** The edge of a `Workspace` a rail stands along. */
export type WorkspaceRailPlacement = 'top' | 'left' | 'right' | 'bottom';

export const WorkspaceContext = createContext<{ layout: WorkspaceLayout; edges: SplitEdges; corners?: SplitCorners }>({
    layout: 'standard',
    edges: { top: true, right: true, bottom: true, left: true }
});

/* The element of the top row a lone pane's bar goes into, which the row registers and every pane of the workspace reads. */
export const TopRowSlotContext = createContext<{ slot: HTMLElement | null; register(element: HTMLElement | null): void }>({
    slot: null,
    register: () => undefined
});

/* Where the rail that reads it stands; a rail outside a `rails` edge stands at the right, as the `rail` prop puts it. */
export const RailPlacementContext = createContext<WorkspaceRailPlacement>('right');

/* The width of a `WorkspaceRail` across its edge. */
export const RAIL_WIDTH = 48;
