import { afterEach, expect, test } from 'bun:test';
import type { ChatAttachment } from '@adecore/agent-contracts';
import { act } from 'react';
import { lateUrl, message, mountRows, unmountRows } from './user-row.fixture.test';

const pill = '[data-chip="image"]';
const thumb = '[data-image-number]';

afterEach(unmountRows);

function file(id: string, mime = 'image/png'): ChatAttachment {
    return { id, mime, name: 'shot.png', path: `/${id}`, size: 12 };
}

function sources(row: Element, selector: string) {
    return [...row.querySelectorAll(`${selector} img`)].map((img) => img.getAttribute('src'));
}

test('numbers only images and pairs three pills with their pictures in attachment order', async () => {
    const row = await mountRows([
        message('Compare [Image #2] to [Image #1] and [Image #3]', [file('pdf', 'application/pdf'), file('photo', 'image/heic'), file('one'), file('two')])
    ]);

    expect(sources(row, thumb)).toEqual(['blob:chat/photo', 'blob:chat/one', 'blob:chat/two']);
    expect([...row.querySelectorAll(thumb)].map((node) => node.textContent)).toEqual(['1', '2', '3']);
    expect(sources(row, pill)).toEqual(['blob:chat/one', 'blob:chat/photo', 'blob:chat/two']);
    expect([...row.querySelectorAll(`${pill} .sr-only`)].map((node) => node.textContent)).toEqual(['[Image #2]', '[Image #1]', '[Image #3]']);
});

test('a late URL reaches the strip and both pills from one host subscription', async () => {
    const { resolve, useUrl } = lateUrl();
    const row = await mountRows([message('[Image #1] and [Image #1]', [file('a')])], useUrl);

    expect(row.querySelectorAll(pill)).toHaveLength(2);
    expect(row.querySelector(thumb)?.textContent).toContain('2×');
    expect(row.querySelector(pill)?.getAttribute('role')).toBe('img');
    expect(resolve).toHaveLength(1);
    await act(async () => resolve[0]!('blob:ready'));
    expect(sources(row, thumb)).toEqual(['blob:ready']);
    expect(sources(row, pill)).toEqual(['blob:ready', 'blob:ready']);
    expect(row.querySelector(pill)?.getAttribute('role')).toBe('button');
});

test('same text in two messages keeps URLs, focus and hover local to each picture', async () => {
    const text = '[Image #1] [Image #2] [Image #1]';
    const row = await mountRows([message(text, [file('a'), file('b')]), message(text, [file('c'), file('d')], 'second')]);
    const [first, second] = row.querySelectorAll<HTMLElement>(pill);
    const [firstThumb, secondThumb] = row.querySelectorAll<HTMLElement>(thumb);
    const lit = () => [...row.querySelectorAll('[data-lit]')].map((node) => node.querySelector('img')?.getAttribute('src'));

    expect(sources(row, pill)).toEqual(['blob:chat/a', 'blob:chat/b', 'blob:chat/a', 'blob:chat/c', 'blob:chat/d', 'blob:chat/c']);
    await act(async () => first!.focus());
    expect(lit()).toEqual(['blob:chat/a', 'blob:chat/a', 'blob:chat/a']);
    await act(async () => first!.blur());
    await act(async () => secondThumb!.querySelector('button')!.focus());
    expect(lit()).toEqual(['blob:chat/b', 'blob:chat/b']);
    await act(async () => secondThumb!.querySelector('button')!.blur());
    await act(async () => {
        firstThumb!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(lit()).toEqual(['blob:chat/a', 'blob:chat/a', 'blob:chat/a']);
    await act(async () => {
        firstThumb!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(lit()).toEqual([]);
    await act(async () => {
        second!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(lit()).toEqual(['blob:chat/b', 'blob:chat/b']);
});

test('a quote with a source keeps its text while the answer points to its own picture', async () => {
    const row = await mountRows([
        {
            ...message('> Earlier [Image #1]\n\nSee [Image #1] and [Image #2]', [file('new')]),
            quotes: [{ from: 0, to: 20, answer: { from: 22, to: 53 }, source: { kind: 'reply', itemId: 'original' } }]
        }
    ]);
    const quote = [...row.querySelectorAll('button')].find((button) => button.textContent === 'Earlier [Image #1]');
    const body = row.querySelector('.chat-markdown');

    expect(quote).toBeDefined();
    expect(quote?.querySelector(pill)).toBeNull();
    expect(sources(body!, pill)).toEqual(['blob:chat/new']);
    expect(body?.textContent).toContain('and [Image #2]');
    expect(row.querySelector(thumb)?.textContent).toBe('1');
});

test('an older message with no valid label keeps the unnumbered strip', async () => {
    const row = await mountRows([message('See the screenshot', [file('old')])]);

    expect(row.querySelector(thumb)).toBeNull();
    expect(row.querySelector(pill)).toBeNull();
    expect(row.querySelector('button img')?.getAttribute('src')).toBe('blob:chat/old');
    expect(row.querySelector('.chat-markdown')?.textContent).toBe('See the screenshot');
});

test('a pill opens the matching preview and arrows walk only the strip', async () => {
    const row = await mountRows([message('[Image #1] [Image #2] [Image #1]', [file('a'), file('b')])]);
    await act(async () => row.querySelectorAll<HTMLElement>(pill)[1]!.click());
    const stage = document.querySelector('.lightbox-stage');
    expect(stage?.querySelector('img')?.getAttribute('src')).toBe('blob:chat/b');
    await act(async () => {
        stage!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(stage?.querySelector('img')?.getAttribute('src')).toBe('blob:chat/a');
});
