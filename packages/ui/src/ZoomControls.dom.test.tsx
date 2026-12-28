import { describe, expect, test } from 'bun:test';
import { act } from 'react';
import { testPage } from './render.fixture.test.tsx';
import { ZoomControls, type ZoomControlsProps } from './ZoomControls.tsx';

describe('the zoom controls in use', () => {
    const { container, render, unmount } = testPage();

    const openPresets = async (side?: ZoomControlsProps['side']): Promise<string | null> => {
        await render(<ZoomControls zoom={1} onZoomChange={() => {}} onFitAll={() => {}} {...(side === undefined ? {} : { side })} />);
        const trigger = [...container.querySelectorAll('button')].find((button) => button.textContent === '100%');
        await act(async () => trigger!.click());

        return document.querySelector('[role="menu"]')?.getAttribute('data-side') ?? null;
    };

    test('open the presets above a dock unless asked to open them below a toolbar', async () => {
        expect(await openPresets()).toBe('top');
        await unmount();
        expect(await openPresets('bottom')).toBe('bottom');
    });
});
