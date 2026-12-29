import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { ComposerBox } from './ComposerBox';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

/* A box with an input, a control in its footer and a menu of that control in a portal, beside a button elsewhere. */
async function draw(props: Partial<ComponentProps<typeof ComposerBox>>): Promise<{ collapsed(): boolean; focus(name: string): Promise<void> }> {
    if (host === null) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }

    const page = host;

    await act(async () =>
        root!.render(
            <>
                <ComposerBox
                    data-box=""
                    footer={
                        <>
                            <button type="button" name="model" />
                            {createPortal(<button type="button" name="menu" />, page)}
                        </>
                    }
                    {...props}
                >
                    <input name="input" />
                </ComposerBox>
                <button type="button" name="elsewhere" />
            </>
        )
    );

    return {
        collapsed: () => page.querySelector('[data-box]')!.hasAttribute('data-collapsed'),
        focus: (name) => act(async () => page.querySelector<HTMLElement>(`[name="${name}"]`)!.focus())
    };
}

describe('a collapsible composer box', () => {
    test('opens with the focus, stays open in a menu of its footer and folds when the focus leaves', async () => {
        const box = await draw({ collapsible: true });
        expect(box.collapsed()).toBe(true);

        for (const name of ['input', 'model', 'menu']) {
            await box.focus(name);
            expect(box.collapsed()).toBe(false);
        }

        await box.focus('elsewhere');
        expect(box.collapsed()).toBe(true);
    });

    test('folds while its caller is away, also with the focus, until a person types', async () => {
        const box = await draw({ collapsible: true, away: false });
        await box.focus('input');
        expect((await draw({ collapsible: true, away: true })).collapsed()).toBe(true);

        await act(async () => document.querySelector('[name="input"]')!.dispatchEvent(new Event('input', { bubbles: true })));
        expect(box.collapsed()).toBe(false);

        await draw({ collapsible: true, away: false });
        expect((await draw({ collapsible: true, away: true })).collapsed()).toBe(true);
    });

    test('stays open while its caller or held files need the footer', async () => {
        expect((await draw({ collapsible: true, expanded: true })).collapsed()).toBe(false);
        expect((await draw({ collapsible: true, dragging: true })).collapsed()).toBe(false);
    });

    test('never folds unless asked to', async () => {
        expect((await draw({})).collapsed()).toBe(false);
    });
});
