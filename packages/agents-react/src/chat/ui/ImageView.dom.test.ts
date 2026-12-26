import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ResourceUrl } from '../../host/host';
import { ImageThumb } from './ImageView';

// happy-dom reads the drag math from a layout it does not have, so only what is pressed and clicked counts here.
function fire(target: Element, type: string, init: MouseEventInit = {}): Promise<void> {
    const event = type.startsWith('pointer')
        ? new PointerEvent(type, { bubbles: true, pointerId: 1, ...init })
        : new MouseEvent(type, { bubbles: true, ...init });

    return act(async () => void target.dispatchEvent(event));
}

const PROTOTYPE = HTMLElement.prototype;
const width = Object.getOwnPropertyDescriptor(PROTOTYPE, 'offsetWidth')!;
const height = Object.getOwnPropertyDescriptor(PROTOTYPE, 'offsetHeight')!;

afterEach(() => {
    Object.defineProperty(PROTOTYPE, 'offsetWidth', width);
    Object.defineProperty(PROTOTYPE, 'offsetHeight', height);
});

async function mounted(source: ResourceUrl, run: (element: HTMLElement) => Promise<void> | void): Promise<void> {
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => root.render(createElement(ImageThumb, { source, alt: 'Picture' })));
        await run(element);
    } finally {
        await act(async () => root.unmount());
        element.remove();
    }
}

test('a picture that was drawn before holds its place when it mounts again, also under another URL', async () => {
    Object.defineProperty(PROTOTYPE, 'offsetWidth', { configurable: true, get: () => 448 });
    Object.defineProperty(PROTOTYPE, 'offsetHeight', { configurable: true, get: () => 280 });

    await mounted({ url: 'blob:first', failure: null, key: 'picture' }, async (element) => {
        expect(element.querySelector('button')!.style.height).toBe('');
        await act(async () => element.querySelector('img')!.dispatchEvent(new Event('load')));
    });

    await mounted({ url: null, failure: null, key: 'picture' }, (element) => {
        expect(element.querySelector('span')!.style.height).toBe('280px');
    });

    await mounted({ url: 'blob:second', failure: null, key: 'picture' }, async (element) => {
        const button = element.querySelector('button')!;
        expect(button.style.height).toBe('280px');
        await act(async () => element.querySelector('img')!.dispatchEvent(new Event('load')));
        expect(button.style.height).toBe('');
    });
});

test('a press on a zoomed picture leaves the lightbox open, and one on the room around it closes it', async () => {
    await mounted({ url: 'blob:first', failure: null, key: 'picture' }, async (element) => {
        await fire(element.querySelector('button')!, 'click');
        const stage = document.querySelector('.lightbox-stage')!;
        stage.setPointerCapture = () => undefined;
        const picture = stage.querySelector('img')!;
        await fire(document.querySelector('[aria-label="Zoom in"]')!, 'click');
        const scale = () => (stage.querySelector('img') as HTMLElement).style.transform.replace(/.*scale/, '');
        expect(scale()).not.toBe('(1)');

        // The stage took the pointer, so the click and the double-click go to the stage and not to the picture.
        await fire(picture, 'pointerdown');
        await fire(stage, 'pointerup');
        await fire(stage, 'click');
        await fire(stage, 'dblclick');
        expect(document.querySelector('.lightbox')!.hasAttribute('data-open')).toBe(true);
        expect(scale()).toBe('(1)');

        await fire(stage, 'pointerdown');
        await fire(stage, 'pointerup');
        await fire(stage, 'click');
        expect(document.querySelector('.lightbox')?.hasAttribute('data-open') ?? false).toBe(false);
    });
});
