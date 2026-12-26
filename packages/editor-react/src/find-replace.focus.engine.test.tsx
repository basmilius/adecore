import './test-setup.ts';
import { expect, test } from 'bun:test';
import { press } from '@adecore/editor/testing';
import { act, createElement } from 'react';
import { FindReplace } from './FindReplace.tsx';
import { besideEditor, mountBesideEditor } from './test-support.ts';

function setup() {
    const context = mountBesideEditor('one\ntwo\nthree');
    const { document, window } = context.mounted.page;

    // React falls back to the old IE input events and to a selection API on a page that has neither.
    Object.assign(window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) });
    Object.assign(window.HTMLElement.prototype, { attachEvent: () => undefined, detachEvent: () => undefined });

    const outside = document.createElement('button');
    document.body.append(outside);

    return { ...context, outside };
}

/* What a browser does on a focus, which React's input handling waits for when the page has no support for the input event. */
function focusField(context: ReturnType<typeof setup>, field: HTMLElement): void {
    field.focus();
    field.dispatchEvent(new (context.mounted.page.window as never as { Event: typeof Event }).Event('focusin', { bubbles: true }));
}

async function openWidget(context: ReturnType<typeof setup>, onClose: () => void = () => undefined): Promise<void> {
    await act(async () => context.root.render(createElement(FindReplace, { editor: context.mounted.editor, onClose })));
}

test('Escape in the replace field hands the keyboard back to the editor', async () => {
    await besideEditor(setup(), async (context) => {
        await openWidget(context);
        const fields = context.container.querySelectorAll<HTMLInputElement>('input[type="text"]');
        focusField(context, fields[1]!);
        await act(async () => void press(context.mounted.page.window, fields[1]!, 'Escape'));

        expect(context.mounted.page.document.activeElement).toBe(context.mounted.input);

        context.mounted.press('a', { ctrlKey: true });

        expect(context.mounted.editor.getSelection().end).toEqual({ line: 2, character: 5 });
    });
});

test('the editor gets the keyboard when the widget goes away with the focus inside it', async () => {
    await besideEditor(setup(), async (context) => {
        await openWidget(context);
        focusField(context, context.container.querySelector<HTMLInputElement>('input[type="text"]')!);
        await act(async () => context.root.render(null));

        expect(context.mounted.page.document.activeElement).toBe(context.mounted.input);
    });
});

test('the widget leaves the focus alone when it goes away while the person is elsewhere', async () => {
    await besideEditor(setup(), async (context) => {
        await openWidget(context);
        context.outside.focus();
        await act(async () => context.root.render(null));

        expect(context.mounted.page.document.activeElement).toBe(context.outside);
    });
});
