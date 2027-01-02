import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { WindowControlsOffsetContext } from '../window-controls.ts';
import { RAIL_WIDTH, RailPlacementContext, TopRowSlotContext, WorkspaceContext, type WorkspaceLayout, type WorkspaceRailPlacement } from './context.ts';
import type { SplitCorners, SplitEdges } from './geometry.ts';
import { hasNode } from './has-node.ts';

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

export interface WorkspaceProps extends useRender.ComponentProps<'div'> {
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

    /**
     * With `rails`, a soft light in this CSS color in the well, behind the start of the title bar. Another color fades
     * in; `null` fades the light out, which leaving the prop out does not.
     */
    glow?: string | null;

    /** How strong the glow is, from 0 to 1. Half by default; another strength fades in. */
    glowStrength?: number;

    /**
     * How far the grain of the glow reaches: only the light, the default, or the whole well, in the glow's color near
     * the light and neutral past it. Over the whole well the side panel lets it through as well.
     */
    glowGrain?: 'glow' | 'workspace';

    /** Auto-sized regions keep their own width, separators and opening animation. */
    sidebarWidth?: number | 'auto';

    sidePanelWidth?: number | 'auto';
    sidebarOpen?: boolean;
    sidePanelOpen?: boolean;
}

const SHEET_RADIUS = 12;

type Corner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';

interface WorkspaceGlowProps {
    color: string | null;
    strength: number;
    grain: 'glow' | 'workspace';
}

interface WorkspaceLight {
    id: number;
    color: string;
}

/* The light that is there and the ones still fading out. A light whose fade never ran leaves no event, so the count is capped. */
const MAX_LIGHTS = 3;

function WorkspaceGlow({ color, strength, grain }: WorkspaceGlowProps) {
    const [lights, setLights] = useState<readonly WorkspaceLight[]>(() => (color === null ? [] : [{ id: 0, color }]));
    const current = lights.at(-1);

    // Without a color the last light stays, since the whole glow fades out around it.
    if (color !== null && color !== current?.color) {
        setLights([...lights, { id: (current?.id ?? 0) + 1, color }].slice(-MAX_LIGHTS));
    }

    return (
        <span
            aria-hidden
            className="ade-workspace-glow"
            data-off={color === null || undefined}
            data-grain={grain}
            style={{ '--workspace-glow': color ?? undefined, '--workspace-glow-strength': strength } as CSSProperties}
        >
            {lights.map((light) => (
                <span
                    key={light.id}
                    className="ade-workspace-light"
                    data-later={light.id > 0 || undefined}
                    data-leaving={light !== current || undefined}
                    style={{ '--workspace-glow': light.color } as CSSProperties}
                    onTransitionEnd={(event) => {
                        if (light !== current && event.propertyName === 'opacity') {
                            setLights((held) => held.filter((other) => other.id !== light.id));
                        }
                    }}
                />
            ))}
        </span>
    );
}

function ignore() {
    return undefined;
}

/** The sidebar, the toolbar and the content on one raised sheet, with the side panel and the rails behind it. */
export function Workspace({
    layout = 'standard',
    toolbar,
    sidebar,
    sidePanel,
    rails,
    rail,
    sidebarPlacement = 'inside',
    glow,
    glowStrength = 0.5,
    glowGrain = 'glow',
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
    const hasTop = framed && hasNode(rails.top);
    const hasLeft = framed && hasNode(rails.left);
    const hasRight = framed && hasNode(rails.right);
    const hasBottom = framed && hasNode(rails.bottom);
    const hasSidebar = hasNode(sidebar);
    const hasPanel = hasNode(sidePanel);
    const hasRail = !framed && hasNode(rail);
    const glowing = framed && glow !== undefined;
    const grained = glowing && glowGrain === 'workspace';
    const outside = framed && sidebarPlacement === 'outside';
    const leftOpen = hasSidebar && (sidebarOpen ?? true);
    const rightOpen = hasPanel && (sidePanelOpen ?? true);
    const hasToolbar = hasNode(toolbar);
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

        const roundCorners: Corner[] = [
            ...(rounded.topLeft ? (['top-left'] as const) : []),
            ...(rounded.topRight ? (['top-right'] as const) : []),
            ...(rounded.bottomRight ? (['bottom-right'] as const) : []),
            ...(rounded.bottomLeft ? (['bottom-left'] as const) : [])
        ];

        body = (
            <>
                {glowing && <WorkspaceGlow color={glow} strength={glowStrength} grain={glowGrain} />}
                {hasTop && <TopRowSlotContext value={{ slot: topRowSlot, register: setTopRowSlot }}>{edge('top', rails.top)}</TopRowSlotContext>}
                {hasLeft && edge('left', rails.left)}
                <WindowControlsOffsetContext value={controlsOffset}>
                    {outside && sidebarElement}
                    {sheet(rounded)}
                </WindowControlsOffsetContext>
                {panelElement}
                {hasRight && edge('right', rails.right)}
                {hasBottom && edge('bottom', rails.bottom)}
                {glowing &&
                    roundCorners.map((corner) => (
                        <span key={corner} aria-hidden className="ade-workspace-corner" data-corner={corner}>
                            <WorkspaceGlow color={glow} strength={glowStrength} grain={glowGrain} />
                        </span>
                    ))}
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
            style: grained ? ({ '--workspace-glow-strength': glow === null ? 0 : glowStrength, ...style } as CSSProperties) : style,
            'data-layout': layout,
            'data-rails': framed || undefined,
            'data-glow': glowing || undefined,
            'data-glow-grain': glowing ? glowGrain : undefined,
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
