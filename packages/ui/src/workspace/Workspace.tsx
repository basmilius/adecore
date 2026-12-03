import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { useState, type ReactNode } from 'react';
import type { PartProps } from '../part-props.ts';
import { WindowControlsOffsetContext } from '../window-controls.ts';
import { RAIL_WIDTH, RailPlacementContext, TopRowSlotContext, WorkspaceContext, type WorkspaceLayout, type WorkspaceRailPlacement } from './context.ts';
import type { SplitCorners, SplitEdges } from './geometry.ts';

/** What stands along each edge of a `Workspace`. A rail left out is not there. */
export interface WorkspaceRails {
    /** The title bar over the sheet, usually a `WorkspaceTopRow`. */
    top?: ReactNode;

    /** A column from under the title bar to the bottom, usually a `WorkspaceRail`. */
    left?: ReactNode;

    /** A column over the window's full height, usually a `WorkspaceRail`. */
    right?: ReactNode;

    /** A bar under the sheet, such as a `WorkspaceStatusBar`. */
    bottom?: ReactNode;
}

export interface WorkspaceProps extends PartProps<'div'> {
    layout?: WorkspaceLayout;
    toolbar?: ReactNode;
    sidebar?: ReactNode;
    sidePanel?: ReactNode;

    /** The rails around the sheet. Once given, it decides every edge and `rail` is left out. */
    rails?: WorkspaceRails;

    /** A column at the window's right edge, after the side panel, usually a `WorkspaceRail`. Short for `rails={{ right }}` in the older frame. */
    rail?: ReactNode;

    /** With `rails`, the sidebar can stand outside the sheet, between the left rail and the sheet. */
    sidebarPlacement?: 'inside' | 'outside';

    /** Auto-sized regions keep their own width, separators and opening animation. */
    sidebarWidth?: number | 'auto';

    sidePanelWidth?: number | 'auto';
    sidebarOpen?: boolean;
    sidePanelOpen?: boolean;
}

const SHEET_RADIUS = 12;

const isPresent = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false;

const ignore = () => undefined;

/** The sidebar, the toolbar and the content on one raised sheet, with the side panel and the rails behind it. */
export function Workspace({
    layout = 'standard',
    toolbar,
    sidebar,
    sidePanel,
    rails,
    rail,
    sidebarPlacement = 'inside',
    sidebarWidth = 248,
    sidePanelWidth = 320,
    sidebarOpen,
    sidePanelOpen,
    children,
    className,
    ref,
    render,
    style,
    ...props
}: WorkspaceProps) {
    const framed = rails !== undefined;
    const hasTop = framed && isPresent(rails.top);
    const hasLeft = framed && isPresent(rails.left);
    const hasRight = framed && isPresent(rails.right);
    const hasBottom = framed && isPresent(rails.bottom);
    const hasSidebar = isPresent(sidebar);
    const hasPanel = isPresent(sidePanel);
    const hasRail = !framed && isPresent(rail);
    const outside = framed && sidebarPlacement === 'outside';
    const leftOpen = hasSidebar && (sidebarOpen ?? true);
    const rightOpen = hasPanel && (sidePanelOpen ?? true);
    const hasToolbar = isPresent(toolbar);
    const [topRowSlot, setTopRowSlot] = useState<HTMLElement | null>(null);

    const sidebarElement = hasSidebar && (
        <aside className="ade-workspace-sidebar" data-auto={sidebarWidth === 'auto' || undefined} style={{ width: sidebarWidth }}>
            {sidebar}
        </aside>
    );

    const panelElement = hasPanel && (
        <aside className="ade-workspace-side-panel" data-auto={sidePanelWidth === 'auto' || undefined} style={{ width: sidePanelWidth }}>
            {sidePanel}
        </aside>
    );

    const sheet = (rounded?: Omit<SplitCorners, 'radius'>) => (
        <div
            className="ade-workspace-sheet"
            data-round-top-left={rounded?.topLeft || undefined}
            data-round-top-right={rounded?.topRight || undefined}
            data-round-bottom-right={rounded?.bottomRight || undefined}
            data-round-bottom-left={rounded?.bottomLeft || undefined}
        >
            {!outside && sidebarElement}
            <div className="ade-workspace-center">
                {hasToolbar && <div className="ade-workspace-toolbar">{toolbar}</div>}
                <div className="ade-workspace-content">{children}</div>
            </div>
        </div>
    );

    const edge = (placement: WorkspaceRailPlacement, node: ReactNode) => (
        <div className="ade-workspace-edge" data-edge={placement}>
            <RailPlacementContext value={placement}>{node}</RailPlacementContext>
        </div>
    );

    // The sheet's right edge is rounded, so panes along it keep their corners, whatever stands beside the sheet.
    let edges: SplitEdges = { top: !hasToolbar, right: false, bottom: true, left: !leftOpen };
    let corners: SplitCorners | undefined;
    let body: ReactNode;

    if (framed) {
        const besideLeft = hasLeft || (outside && leftOpen);
        const besideRight = hasRight || rightOpen;
        const left = outside || !leftOpen;

        // A corner rounds only where neither of its edges meets the window's edge.
        const rounded = {
            topLeft: besideLeft && hasTop,
            topRight: besideRight && hasTop,
            bottomRight: besideRight && hasBottom,
            bottomLeft: besideLeft && hasBottom
        };

        // Beside a left rail, the traffic lights stand past it; under a title bar, they are out of reach.
        const controlsOffset = hasTop ? Number.POSITIVE_INFINITY : hasLeft ? RAIL_WIDTH : 0;

        // The sheet meets its rails without a gap, so panes along it stay square except at a rounded corner.
        edges = { top: !hasToolbar, right: true, bottom: true, left };
        corners = {
            radius: SHEET_RADIUS,
            topLeft: rounded.topLeft && !hasToolbar && left,
            topRight: rounded.topRight && !hasToolbar,
            bottomRight: rounded.bottomRight,
            bottomLeft: rounded.bottomLeft && left
        };

        body = (
            <>
                {hasTop && <TopRowSlotContext value={{ slot: topRowSlot, register: setTopRowSlot }}>{edge('top', rails.top)}</TopRowSlotContext>}
                {hasLeft && edge('left', rails.left)}
                <WindowControlsOffsetContext value={controlsOffset}>
                    {outside && sidebarElement}
                    {sheet(rounded)}
                </WindowControlsOffsetContext>
                {panelElement}
                {hasRight && edge('right', rails.right)}
                {hasBottom && edge('bottom', rails.bottom)}
            </>
        );
    } else {
        body = (
            <>
                {sheet()}
                {panelElement}
                {hasRail && rail}
            </>
        );
    }

    const element = useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: {
            ...props,
            className: clsx('ade-workspace', className),
            style,
            'data-layout': layout,
            'data-rails': framed || undefined,
            'data-toolbar': hasToolbar || undefined,
            'data-sidebar': leftOpen || undefined,
            'data-sidebar-placement': framed ? sidebarPlacement : undefined,
            'data-side-panel': rightOpen || undefined,
            'data-rail': hasRail || undefined,
            children: body
        }
    });

    // With a title bar, only the row in it owns the slot, so a row left in the toolbar never takes it, whatever mounts first.
    const slot = { slot: topRowSlot, register: hasTop ? ignore : setTopRowSlot };

    return (
        <WorkspaceContext value={{ layout, edges, corners }}>
            <TopRowSlotContext value={slot}>{element}</TopRowSlotContext>
        </WorkspaceContext>
    );
}
