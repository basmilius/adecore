import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { useTopRowSlot } from './top-row-slot.ts';
import { Workspace, type WorkspaceRails } from './Workspace.tsx';
import { WorkspaceTopRow } from './WorkspaceTopRow.tsx';

const FRAME: WorkspaceRails = { top: 'Title', left: 'Rail' };

let root: Root | null = null;

function LoneBar() {
    const slot = useTopRowSlot();

    return slot ? createPortal(<span data-lone-bar="" />, slot) : null;
}

async function drawGlow(glow: string | null | undefined, rails?: WorkspaceRails, strength?: number): Promise<HTMLElement> {
    root ??= createRoot(document.body.appendChild(document.createElement('div')));

    await act(async () => root!.render(<Workspace glow={glow} glowStrength={strength} rails={rails} />));

    return document.querySelector<HTMLElement>('.ade-workspace')!;
}

async function draw(rails: { top?: ReactNode } | undefined): Promise<HTMLElement> {
    const host = document.body;

    root ??= createRoot(host.appendChild(document.createElement('div')));

    await act(async () => {
        root!.render(
            <Workspace rails={rails} toolbar={<WorkspaceTopRow data-row="toolbar">Toolbar</WorkspaceTopRow>}>
                <LoneBar />
            </Workspace>
        );
    });

    return host;
}

function rowOfBar(host: HTMLElement) {
    return host.querySelector('[data-lone-bar]')?.closest('header')?.getAttribute('data-row');
}

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('the top row slot', () => {
    test('belongs to the title bar once there is one, and to the toolbar row before and after', async () => {
        const title = <WorkspaceTopRow data-row="title">Title</WorkspaceTopRow>;

        expect(rowOfBar(await draw(undefined))).toBe('toolbar');
        expect(rowOfBar(await draw({ top: title }))).toBe('title');
        expect(rowOfBar(await draw({}))).toBe('toolbar');
    });
});

describe('the glow', () => {
    test.each([
        ['without the prop', undefined, FRAME],
        ['without rails', 'red', undefined]
    ])('is not there %s', async (_, glow, rails) => {
        const workspace = await drawGlow(glow, rails);

        expect(workspace.dataset.glow).toBeUndefined();
        expect(workspace.querySelector('.ade-workspace-glow, .ade-workspace-corner')).toBeNull();
    });

    test('is drawn again in each round corner of the sheet', async () => {
        const workspace = await drawGlow('red', { top: 'Title', left: 'Rail', right: 'Rail' });
        const corners = [...workspace.querySelectorAll<HTMLElement>('.ade-workspace-corner')];

        expect(corners.map((corner) => corner.dataset.corner)).toEqual(['top-left', 'top-right']);
        expect(workspace.querySelectorAll('.ade-workspace-glow')).toHaveLength(3);
    });

    test('is at half strength unless told otherwise, in the corners too', async () => {
        const strengths = (workspace: HTMLElement) =>
            [...workspace.querySelectorAll<HTMLElement>('.ade-workspace-glow')].map((light) => light.style.getPropertyValue('--workspace-glow-strength'));

        expect(strengths(await drawGlow('red', FRAME))).toEqual(['0.5', '0.5']);
        expect(strengths(await drawGlow('red', FRAME, 0.25))).toEqual(['0.25', '0.25']);
    });

    test('keeps its element for another color and for none, so both fade', async () => {
        const light = (await drawGlow('red', FRAME)).querySelector<HTMLElement>('.ade-workspace-glow')!;

        expect(light.style.getPropertyValue('--workspace-glow')).toBe('red');

        const next = (await drawGlow('blue', FRAME)).querySelector<HTMLElement>('.ade-workspace-glow')!;

        expect(next).toBe(light);
        expect(next.style.getPropertyValue('--workspace-glow')).toBe('blue');
        expect(next.dataset.off).toBeUndefined();

        const off = (await drawGlow(null, FRAME)).querySelector<HTMLElement>('.ade-workspace-glow')!;

        expect(off).toBe(light);
        expect(off.dataset.off).toBe('true');
    });
});
