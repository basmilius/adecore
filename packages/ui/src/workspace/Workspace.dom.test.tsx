import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { useTopRowSlot } from './top-row-slot.ts';
import { Workspace, type WorkspaceProps, type WorkspaceRails } from './Workspace.tsx';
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

    test('fades from one color to the next through a light of each, and drops the old one', async () => {
        const lights = (workspace: HTMLElement) => [...workspace.querySelector('.ade-workspace-glow')!.querySelectorAll<HTMLElement>('.ade-workspace-light')];
        const colors = (workspace: HTMLElement) => lights(workspace).map((light) => [light.style.getPropertyValue('--workspace-glow'), light.dataset.leaving]);

        expect(colors(await drawGlow('red', FRAME))).toEqual([['red', undefined]]);

        const workspace = await drawGlow('blue', FRAME);

        expect(colors(workspace)).toEqual([
            ['red', 'true'],
            ['blue', undefined]
        ]);

        const ended = Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' });

        await act(async () => lights(workspace)[0]!.dispatchEvent(ended));

        expect(colors(workspace)).toEqual([['blue', undefined]]);
        expect(colors(await drawGlow(null, FRAME))).toEqual([['blue', undefined]]);
    });

    test('never holds more than three lights, also where no fade runs', async () => {
        for (const color of ['red', 'blue', 'green', 'yellow', 'purple']) {
            await drawGlow(color, FRAME);
        }

        expect(document.querySelector('.ade-workspace-glow')!.querySelectorAll('.ade-workspace-light')).toHaveLength(3);
    });
});

describe('the grain of the glow', () => {
    async function drawGrain(props: Pick<WorkspaceProps, 'glow' | 'glowStrength' | 'glowGrain' | 'rails' | 'style'>): Promise<HTMLElement> {
        root ??= createRoot(document.body.appendChild(document.createElement('div')));

        await act(async () => root!.render(<Workspace rails={FRAME} {...props} />));

        return document.querySelector<HTMLElement>('.ade-workspace')!;
    }

    const grains = (workspace: HTMLElement) => [...workspace.querySelectorAll<HTMLElement>('.ade-workspace-glow')].map((light) => light.dataset.grain);

    test('stays in the light unless told otherwise, and leaves the well as it is', async () => {
        const workspace = await drawGrain({ glow: 'red' });

        expect(workspace.dataset.glowGrain).toBe('glow');
        expect(grains(workspace)).toEqual(['glow', 'glow']);
        expect(workspace.style.getPropertyValue('--workspace-glow-strength')).toBe('');
    });

    test('lies over the whole well, in the corners too, with a well that follows its strength', async () => {
        const workspace = await drawGrain({ glow: 'red', glowStrength: 0.25, glowGrain: 'workspace', style: { height: 300 } });

        expect(workspace.dataset.glowGrain).toBe('workspace');
        expect(grains(workspace)).toEqual(['workspace', 'workspace']);
        expect(workspace.style.getPropertyValue('--workspace-glow-strength')).toBe('0.25');
        expect(workspace.style.height).toBe('300px');
    });

    test('gives the well back its own color once the glow is off', async () => {
        const workspace = await drawGrain({ glow: null, glowGrain: 'workspace' });

        expect(workspace.style.getPropertyValue('--workspace-glow-strength')).toBe('0');
    });

    test('is not there without a glow or without rails', async () => {
        expect((await drawGrain({ glowGrain: 'workspace' })).dataset.glowGrain).toBeUndefined();
        expect((await drawGrain({ glow: 'red', glowGrain: 'workspace', rails: undefined })).dataset.glowGrain).toBeUndefined();
    });
});
