import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { useTopRowSlot } from './top-row-slot.ts';
import { Workspace } from './Workspace.tsx';
import { WorkspaceTopRow } from './WorkspaceTopRow.tsx';

let root: Root | null = null;

function LoneBar() {
    const slot = useTopRowSlot();

    return slot ? createPortal(<span data-lone-bar="" />, slot) : null;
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
