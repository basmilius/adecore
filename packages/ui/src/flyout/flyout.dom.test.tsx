import { beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { press, settle, testPage } from '../render.fixture.test.tsx';
import { createToastStore, type ToastStoreHook } from '../toast-store.ts';
import { Toasts } from '../Toasts.tsx';
import * as Flyout from './index.parts.ts';

describe('a card beside a panel', () => {
    const { container, render } = testPage();
    let asked: boolean[];
    let toasts: ToastStoreHook;

    beforeEach(() => {
        asked = [];
        toasts = createToastStore();
    });

    function Harness({ expanded = false, dismissible = true }: { expanded?: boolean; dismissible?: boolean }) {
        const [panel, setPanel] = useState<HTMLElement | null>(null);
        const [row, setRow] = useState<HTMLElement | null>(null);

        return (
            <>
                <main>
                    <button type="button">Work</button>
                </main>
                <aside ref={setPanel}>
                    <p>Nothing here</p>
                    <button ref={setRow} type="button">
                        Row
                    </button>
                    <div className="sliding-column-resize" />
                </aside>
                <Toasts store={toasts} />
                <Flyout.Root open={panel !== null} onOpenChange={(open) => asked.push(open)} beside={panel} expanded={expanded} dismissible={dismissible}>
                    <Flyout.Popup anchor={row}>
                        <Flyout.Title>Run</Flyout.Title>
                        <input aria-label="Draft" />
                    </Flyout.Popup>
                </Flyout.Root>
            </>
        );
    }

    const pressOn = (target: Element): Promise<void> =>
        act(async () => {
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
                target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
            }
        });

    const shade = (): Element => document.querySelector('.flyout-backdrop')!;
    const draft = (): HTMLInputElement => document.querySelector<HTMLInputElement>('[aria-label="Draft"]')!;

    test('asks to close for a press on the page, on an empty spot of its panel and for Escape, not for one on a row', async () => {
        await render(<Harness />);
        await settle();
        await pressOn(container.querySelector('aside button')!);
        expect(asked).toEqual([]);
        await pressOn(container.querySelector('main button')!);
        expect(asked).toEqual([false]);
        await pressOn(container.querySelector('aside p')!);
        expect(asked).toEqual([false, false]);
        await press('Escape');
        expect(asked).toEqual([false, false, false]);
    });

    test('stays open for a press on a toast and on the edge the panel is resized by', async () => {
        await render(<Harness />);
        await settle();
        await pressOn(container.querySelector('[role="status"]')!);
        await pressOn(container.querySelector('.sliding-column-resize')!);
        expect(asked).toEqual([]);
    });

    test('takes the press from embedded pages and the title bar only while that press closes it', async () => {
        await render(<Harness />);
        await settle();
        expect(document.documentElement.hasAttribute('data-popup-open')).toBe(true);
        await render(<Harness dismissible={false} />);
        await settle();
        expect(document.documentElement.hasAttribute('data-popup-open')).toBe(false);
    });

    test('a card that is not dismissible leaves a press on the page and on the shade alone, and hears Escape', async () => {
        await render(<Harness dismissible={false} />);
        await settle();
        await pressOn(container.querySelector('main button')!);
        await render(<Harness dismissible={false} expanded />);
        await settle();
        await pressOn(shade());
        expect(asked).toEqual([]);
        await press('Escape');
        expect(asked).toEqual([false]);
    });

    test('keeps what a person typed while it turns into a dialog, which dims the page and takes the focus', async () => {
        await render(<Harness />);
        await settle();
        const field = draft();
        field.value = 'half a sentence';
        await pressOn(shade());
        expect(asked).toEqual([]);

        await render(<Harness expanded />);
        await settle();
        expect(draft()).toBe(field);
        expect(draft().value).toBe('half a sentence');
        const dialog = draft().closest('[role="dialog"]')!;
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(dialog.contains(document.activeElement)).toBe(true);
        // The page is out of reach for the keyboard and a screen reader, without a close part of the caller's.
        expect(container.querySelector('main')!.closest('[aria-hidden="true"]')).not.toBeNull();
        await pressOn(shade());
        expect(asked).toEqual([false]);
    });
});
