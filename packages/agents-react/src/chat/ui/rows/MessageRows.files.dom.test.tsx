import { afterEach, expect, test } from 'bun:test';
import type { ChatAttachment } from '@adecore/agent-contracts';
import { act } from 'react';
import { lateUrl, message, mountRows, unmountRows } from './user-row.fixture.test';

const pill = '[data-chip="file"]';
const picturePill = '[data-chip="image"]';
const card = '[data-file-number]';

afterEach(unmountRows);

function file(id: string, name: string, mime = 'application/pdf'): ChatAttachment {
    return { id, mime, name, path: `/${id}`, size: 12 };
}

function labels(row: Element, selector: string) {
    return [...row.querySelectorAll(`${selector} .sr-only`)].map((node) => node.textContent);
}

function links(row: Element) {
    return [...row.querySelectorAll(`${card} a`)].map((node) => node.getAttribute('href'));
}

test('numbers the files apart from the pictures and pairs each pill with its card in attachment order', async () => {
    const row = await mountRows([
        message('Put [File #2] and [Image #1] into [File #1], not [File #3]', [
            file('spec', 'spec.pdf'),
            file('shot', 'shot.png', 'image/png'),
            file('plan', 'plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        ])
    ]);

    expect(links(row)).toEqual(['blob:chat/spec', 'blob:chat/plan']);
    expect([...row.querySelectorAll(card)].map((node) => node.getAttribute('data-file-number'))).toEqual(['1', '2']);
    expect([...row.querySelectorAll(card)].map((node) => node.textContent?.at(-1))).toEqual(['1', '2']);
    expect(labels(row, pill)).toEqual(['[File #2]', '[File #1]']);
    expect([...row.querySelectorAll(pill)].map((node) => node.getAttribute('aria-label'))).toEqual(['File 2, plan.docx', 'File 1, spec.pdf']);
    expect([...row.querySelectorAll(`${pill} use`)].map((node) => node.getAttribute('href'))).toEqual(['#seti-blue-word', '#seti-red-pdf']);
    expect(labels(row, picturePill)).toEqual(['[Image #1]']);
    expect(row.querySelector('[data-image-number]')?.textContent).toBe('1');
    expect(row.querySelector('.chat-markdown')?.textContent).toContain('not [File #3]');
});

test('a file named twice says so on its card', async () => {
    const row = await mountRows([message('[File #1] then [File #1]', [file('a', 'a.txt', 'text/plain'), file('b', 'b.txt', 'text/plain')])]);
    const [first, second] = row.querySelectorAll(card);

    expect(row.querySelectorAll(pill)).toHaveLength(2);
    expect(first?.textContent).toContain('2\u00d7');
    expect(second?.textContent).not.toContain('\u00d7');
});

test('a pill opens what a click on its card opens, by the pointer and by the keyboard', async () => {
    const row = await mountRows([message('read [File #1] and [File #2]', [file('a', 'a.pdf'), file('b', 'b.pdf')])]);
    const opened: Array<string | null> = [];

    for (const link of row.querySelectorAll<HTMLAnchorElement>(`${card} a`)) {
        link.addEventListener('click', (event) => {
            event.preventDefault();
            opened.push(link.getAttribute('href'));
        });
    }

    const [, second] = row.querySelectorAll<HTMLElement>(pill);

    expect(second!.getAttribute('role')).toBe('button');
    expect(second!.tabIndex).toBe(0);
    await act(async () => second!.click());
    await act(async () => {
        second!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(opened).toEqual(['blob:chat/b', 'blob:chat/b']);
});

test('a file the host has no address for yet has a pill that opens nothing until it does, from one host subscription', async () => {
    const { resolve, useUrl } = lateUrl();
    const row = await mountRows([message('[File #1] and [File #1]', [file('a', 'a.pdf')])], useUrl);

    expect(row.querySelectorAll(pill)).toHaveLength(2);
    expect(row.querySelector(pill)?.getAttribute('role')).toBe('img');
    expect(resolve).toHaveLength(1);
    await act(async () => resolve[0]!('blob:ready'));
    expect(links(row)).toEqual(['blob:ready']);
    expect(row.querySelector(pill)?.getAttribute('role')).toBe('button');
});

test('a card and its pills light up together, and only those of the same file', async () => {
    const row = await mountRows([
        message('[File #1] [File #2] [File #1] [Image #1]', [file('a', 'a.pdf'), file('b', 'b.pdf'), file('shot', 'shot.png', 'image/png')])
    ]);
    const [firstCard] = row.querySelectorAll<HTMLElement>(card);
    const [, secondPill] = row.querySelectorAll<HTMLElement>(pill);
    const lit = () => [...row.querySelectorAll('[data-lit]')].map((node) => node.getAttribute('data-file-number') ?? node.getAttribute('data-chip-value'));

    await act(async () => {
        firstCard!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(lit()).toEqual(['1', '[File #1]', '[File #1]']);
    await act(async () => {
        firstCard!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(lit()).toEqual([]);
    await act(async () => secondPill!.focus());
    expect(lit()).toEqual(['2', '[File #2]']);
});

test('a message that names only pictures keeps the plain card of a file beside them', async () => {
    const row = await mountRows([message('see [Image #1]', [file('spec', 'spec.pdf'), file('shot', 'shot.png', 'image/png')])]);

    expect(row.querySelector(card)).toBeNull();
    expect(row.querySelector(pill)).toBeNull();
    expect(row.querySelector('a[download="spec.pdf"]')?.getAttribute('href')).toBe('blob:chat/spec');
    expect(labels(row, picturePill)).toEqual(['[Image #1]']);
});

test('a message that names only files keeps the unnumbered strip of its pictures', async () => {
    const row = await mountRows([message('see [File #1] and [Image #2]', [file('shot', 'shot.png', 'image/png'), file('spec', 'spec.pdf')])]);

    expect(row.querySelector('[data-image-number]')).toBeNull();
    expect(row.querySelector('button img')?.getAttribute('src')).toBe('blob:chat/shot');
    expect(labels(row, pill)).toEqual(['[File #1]']);
    expect(row.querySelector('.chat-markdown')?.textContent).toContain('and [Image #2]');
});

test('an older message with no label keeps the plain cards, and a label in code or a quote stays text', async () => {
    const row = await mountRows([
        message('Read the spec', [file('old', 'old.pdf')]),
        message('> [File #1]\n\n`[File #1]`', [file('quoted', 'quoted.pdf')], 'second')
    ]);

    expect(row.querySelector(card)).toBeNull();
    expect(row.querySelector(pill)).toBeNull();
    expect(row.querySelectorAll('a[download]')).toHaveLength(2);
});

test('a quote with a source keeps its text while the answer points to its own file', async () => {
    const row = await mountRows([
        {
            ...message('> Earlier [File #1]\n\nSee [File #1]', [file('new', 'new.pdf')]),
            quotes: [{ from: 0, to: 19, answer: { from: 21, to: 34 }, source: { kind: 'reply', itemId: 'original' } }]
        }
    ]);
    const quote = [...row.querySelectorAll('button')].find((button) => button.textContent === 'Earlier [File #1]');
    const body = row.querySelector('.chat-markdown');

    expect(quote).toBeDefined();
    expect(quote?.querySelector(pill)).toBeNull();
    expect(labels(body!, pill)).toEqual(['[File #1]']);
});
