import { describe, expect, test } from 'bun:test';
import { useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setWindowControlsSource } from '../window-controls.ts';
import { WindowControlsSpacer } from '../WindowControlsSpacer.tsx';
import { WorkspaceContext } from './context.ts';
import { Workspace, type WorkspaceProps } from './Workspace.tsx';
import { WorkspaceRail, WorkspaceRailSeparator } from './WorkspaceRail.tsx';
import { WorkspaceStatusBar } from './WorkspaceStatusBar.tsx';

function regionsOf(markup: string): string[] {
    return [...markup.matchAll(/class="(ade-workspace-[a-z-]+)"(?: data-edge="([a-z]+)")?/g)].map((match) =>
        match[2] ? `${match[1]}:${match[2]}` : match[1]!
    );
}

function Probe() {
    return <output>{JSON.stringify(useContext(WorkspaceContext))}</output>;
}

const frameOf = (props: Omit<WorkspaceProps, 'children'>) => {
    const markup = renderToStaticMarkup(
        <Workspace {...props}>
            <Probe />
        </Workspace>
    );

    return JSON.parse(markup.match(/<output>(.*)<\/output>/)![1]!.replaceAll('&quot;', '"'));
};

describe('Workspace', () => {
    test('lays the sidebar and the content on the sheet, and the panel and the rail behind it', () => {
        const markup = renderToStaticMarkup(
            <Workspace toolbar="Toolbar" sidebar="Sidebar" sidePanel="Panel" rail={<WorkspaceRail />}>
                Content
            </Workspace>
        );

        expect(regionsOf(markup)).toEqual([
            'ade-workspace-sheet',
            'ade-workspace-sidebar',
            'ade-workspace-center',
            'ade-workspace-toolbar',
            'ade-workspace-content',
            'ade-workspace-side-panel',
            'ade-workspace-rail'
        ]);
    });

    test('says whether a rail stands beside it', () => {
        const markup = renderToStaticMarkup(
            <Workspace
                rail={
                    <WorkspaceRail aria-label="Tools">
                        <WorkspaceRailSeparator />
                    </WorkspaceRail>
                }
            >
                Content
            </Workspace>
        );

        expect(markup).toContain('data-rail="true"');
        expect(markup).toContain(
            '<nav aria-label="Tools" class="ade-workspace-rail" data-placement="right"><span aria-hidden="true" class="ade-workspace-rail-separator"></span></nav>'
        );
    });

    test('puts each rail along its edge in reading order, and leaves out the older rail', () => {
        const markup = renderToStaticMarkup(
            <Workspace
                rails={{ top: 'Title', left: <WorkspaceRail />, right: <WorkspaceRail />, bottom: <WorkspaceStatusBar /> }}
                rail={<aside>Older rail</aside>}
                sidebar="Sidebar"
                sidebarPlacement="outside"
                sidePanel="Panel"
            >
                Content
            </Workspace>
        );

        expect(regionsOf(markup)).toEqual([
            'ade-workspace-edge:top',
            'ade-workspace-edge:left',
            'ade-workspace-rail',
            'ade-workspace-sidebar',
            'ade-workspace-sheet',
            'ade-workspace-center',
            'ade-workspace-content',
            'ade-workspace-side-panel',
            'ade-workspace-edge:right',
            'ade-workspace-rail',
            'ade-workspace-edge:bottom',
            'ade-workspace-status-bar'
        ]);
        expect(markup).not.toContain('Older rail');
        expect(markup).toContain('<nav aria-label="Navigation" class="ade-workspace-rail" data-placement="left">');
        expect(markup).toContain('<nav aria-label="Tools" class="ade-workspace-rail" data-placement="right">');
        expect(markup).toContain('<footer aria-label="Status" class="ade-workspace-status-bar">');
    });

    test('keeps the rail prop as the right rail without rails', () => {
        expect(frameOf({ rail: <WorkspaceRail />, toolbar: 'Toolbar' })).toEqual({
            layout: 'standard',
            edges: { top: false, right: false, bottom: true, left: true }
        });
    });

    test('rounds a corner of the sheet only where neither of its edges meets the window', () => {
        expect(frameOf({ rails: { top: 'Title', right: 'Tools' } }).corners).toEqual({
            radius: 12,
            topLeft: false,
            topRight: true,
            bottomRight: false,
            bottomLeft: false
        });
        expect(frameOf({ rails: { left: 'Navigation', bottom: 'Status' }, sidebar: 'Sidebar' })).toMatchObject({
            edges: { top: true, right: true, bottom: true, left: false },
            corners: { topLeft: false, topRight: false, bottomRight: false, bottomLeft: false }
        });
        expect(
            frameOf({ rails: { top: 'Title', bottom: 'Status' }, sidebar: 'Sidebar', sidebarPlacement: 'outside', sidePanel: 'Panel', sidePanelOpen: false })
        ).toMatchObject({
            edges: { left: true },
            corners: { topLeft: true, topRight: false, bottomRight: false, bottomLeft: true }
        });

        const markup = renderToStaticMarkup(
            <Workspace rails={{ top: 'Title', left: 'Navigation', right: 'Tools' }} sidebar="Sidebar" sidebarPlacement="outside">
                Content
            </Workspace>
        );

        expect(markup).toContain('<div class="ade-workspace-sheet" data-round-top-left="true" data-round-top-right="true">');
    });

    test('keeps the window controls clear once past a left rail, and not at all under a title bar', () => {
        const previous = setWindowControlsSource({ inset: () => 134, subscribe: () => () => {} });

        try {
            const beside = renderToStaticMarkup(
                <Workspace rails={{ left: 'Navigation' }}>
                    <WindowControlsSpacer />
                </Workspace>
            );

            const under = renderToStaticMarkup(
                <Workspace rails={{ top: 'Title', left: 'Navigation' }}>
                    <WindowControlsSpacer />
                </Workspace>
            );

            expect(beside).toContain('width:86px');
            expect(under).not.toContain('width:');
        } finally {
            setWindowControlsSource(previous);
        }
    });
});
