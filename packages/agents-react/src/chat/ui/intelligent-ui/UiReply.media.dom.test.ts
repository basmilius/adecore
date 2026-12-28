import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { act } from 'react';
import type { ChatHost } from '../../../host/host';
import { mountReply } from './mounted-reply.fixture.test';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

const host: Partial<ChatHost> = {
    attachments: { useUrl: (_scope, _chat, id) => ({ url: `blob:${id}`, failure: null }), read: () => Promise.reject(new Error('Not read here')) }
};

const COMPARE = '<Compare before="a1" after="a2">Header</Compare>';

test('the arrows move the comparison only while its handle has the focus', async () => {
    const view = await mountReply(COMPARE, host);

    const key = (target: EventTarget, name: string) =>
        act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
        });

    try {
        const { element } = view;
        const handle = () => element.querySelector('[role="slider"]')!;

        expect(handle().getAttribute('aria-valuenow')).toBe('50');
        // A key goes to the focused element only. Nothing here has the focus, so a listener anywhere else (the window, the frame, a sibling) must not move the split.
        expect(document.activeElement).not.toBe(handle());

        for (const target of [window, document, document.body, element.querySelector('figure')!, handle().parentElement!, element.querySelector('img')!]) {
            await key(target, 'ArrowRight');
        }

        expect(handle().getAttribute('aria-valuenow')).toBe('50');
        await act(async () => (handle() as HTMLElement).focus());
        expect(document.activeElement).toBe(handle());
        await key(handle(), 'ArrowRight');
        expect(handle().getAttribute('aria-valuenow')).toBe('52');
        await key(handle(), 'ArrowLeft');
        await key(handle(), 'ArrowLeft');
        expect(handle().getAttribute('aria-valuenow')).toBe('48');
        await key(handle(), 'End');
        expect(handle().getAttribute('aria-valuenow')).toBe('100');
    } finally {
        await view.unmount();
    }
});

test('each picture of a comparison shows only on its own side of the handle', async () => {
    const view = await mountReply(COMPARE, host);

    try {
        const cuts = [...view.element.querySelectorAll<HTMLElement>('div')].flatMap((layer) =>
            layer.style.clipPath ? [layer.style.clipPath.replaceAll('0px', '0')] : []
        );

        expect(cuts).toEqual(['inset(0 50% 0 0)', 'inset(0 0 0 50%)']);
    } finally {
        await view.unmount();
    }
});

test('a model whose view throws says so in its frame and leaves the reply standing', async () => {
    const ModelView = (): never => {
        throw new Error('No WebGL');
    };

    const error = spyOn(console, 'error').mockImplementation(() => undefined);

    const view = await mountReply('<Summary>Done</Summary><Model attachment="m1">Bracket</Model>', { ...host, ModelView }).finally(() => error.mockRestore());

    try {
        const { element } = view;
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Could not show this model');
        expect(element.textContent).toContain('Done');
        expect(element.querySelector('figcaption')?.textContent).toBe('Bracket');
    } finally {
        await view.unmount();
    }
});
