import { afterEach, beforeEach } from 'bun:test';
import i18next from 'i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { setFormatSource, type FormatSource } from './format/locale.ts';
import { fakeFormatSource } from './testing/fake-source.ts';
import { UIProvider } from './UIProvider.tsx';

/* The markup in English, from the global i18next instance of the test preload. */
export function render(node: ReactNode): string {
    return renderToStaticMarkup(<UIProvider i18n={i18next}>{node}</UIProvider>);
}

/* Called by each file that needs it: a hook at the top level of this module would run for the first file of the process only. */
export function installFakeFormats(): void {
    let previous: FormatSource;

    beforeEach(() => {
        previous = setFormatSource(fakeFormatSource());
    });

    afterEach(() => {
        setFormatSource(previous);
    });
}

interface TestPage {
    readonly container: HTMLDivElement;
    render(node: ReactNode): Promise<void>;
    unmount(): Promise<void>;
}

/* Called inside a `describe`, whose tests share the container and each get a root of their own. */
export function testPage(): TestPage {
    const container = document.createElement('div');
    let root: Root | null = null;

    const unmount = async (): Promise<void> => {
        await act(async () => root?.unmount());
        root = null;
    };

    beforeEach(() => {
        document.body.append(container);
    });

    afterEach(async () => {
        await unmount();
        container.remove();
    });

    return {
        container,
        render: async (node) => {
            const mounted = (root ??= createRoot(container));
            await act(async () => mounted.render(node));
        },
        unmount
    };
}

/* Long enough for a popup to open or close and to move the focus. */
export async function settle(): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
}

export async function press(key: string): Promise<void> {
    await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
}

export function type(input: HTMLInputElement, text: string): void {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    // A typed key carries an `inputType`; Base UI reads input without one as autofill and leaves the popup shut.
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}
