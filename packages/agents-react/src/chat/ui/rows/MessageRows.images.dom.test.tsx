import { afterEach, expect, test } from 'bun:test';
import type { ChatAttachment, ChatUserItem } from '@adecore/agent-contracts';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { ChatScopeContext, type ChatScope } from '../../../scope';
import { UserRow } from './MessageRows';

const scope: ChatScope = {
    id: 'message-images',
    keyOf: (chatId) => `message-images/${chatId}`,
    owns: (key) => key.startsWith('message-images/'),
    transport: {} as ChatScope['transport'],
    chats: {} as ChatScope['chats']
};
const pill = '[data-chip="image"]';
const thumb = '[data-image-number]';
let unmount: (() => Promise<void>) | undefined;

afterEach(async () => {
    await unmount?.();
    unmount = undefined;
});

function file(id: string, mime = 'image/png'): ChatAttachment {
    return { id, mime, name: 'shot.png', path: `/${id}`, size: 12 };
}

function message(text: string, attachments: ChatAttachment[], id = 'first'): ChatUserItem {
    return { kind: 'user', text, attachments, id, createdAt: 0, turnId: null };
}

async function mount(items: ChatUserItem[], useUrl: ChatHost['attachments']['useUrl'] = (_, chatId, id) => ({ url: `blob:${chatId}/${id}`, failure: null })) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    await act(async () => {
        root.render(
            <ChatHostProvider host={{ attachments: { useUrl } }}>
                <ChatScopeContext value={scope}>
                    {items.map((item) => (
                        <UserRow key={item.id} chatId="chat" item={item} />
                    ))}
                </ChatScopeContext>
            </ChatHostProvider>
        );
    });

    return container;
}

function sources(row: Element, selector: string) {
    return [...row.querySelectorAll(`${selector} img`)].map((img) => img.getAttribute('src'));
}

test('numbers only images and pairs three pills with their pictures in attachment order', async () => {
    const row = await mount([
        message('Compare [Image #2] to [Image #1] and [Image #3]', [file('pdf', 'application/pdf'), file('photo', 'image/heic'), file('one'), file('two')])
    ]);

    expect(sources(row, thumb)).toEqual(['blob:chat/photo', 'blob:chat/one', 'blob:chat/two']);
    expect([...row.querySelectorAll(thumb)].map((node) => node.textContent)).toEqual(['1', '2', '3']);
    // Each number is a square of one size in a medium weight, whatever the digit.
    expect([...row.querySelectorAll(`${thumb} > span`)].every((badge) => ['size-4.5', 'font-medium'].every((name) => badge.classList.contains(name)))).toBe(
        true
    );
    expect(sources(row, pill)).toEqual(['blob:chat/one', 'blob:chat/photo', 'blob:chat/two']);
    expect([...row.querySelectorAll(`${pill} .sr-only`)].map((node) => node.textContent)).toEqual(['[Image #2]', '[Image #1]', '[Image #3]']);
});

test('a late URL reaches the strip and both pills from one host subscription', async () => {
    const resolve: Array<(url: string) => void> = [];
    function useUrl() {
        const [url, setUrl] = useState<string | null>(null);
        useEffect(() => {
            resolve.push(setUrl);
        }, []);

        return { url, failure: null };
    }
    const row = await mount([message('[Image #1] and [Image #1]', [file('a')])], useUrl);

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
    const row = await mount([message(text, [file('a'), file('b')]), message(text, [file('c'), file('d')], 'second')]);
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
    const row = await mount([{ ...message('> Earlier [Image #1]\n\nSee [Image #1] and [Image #2]', [file('new')]), quoteSource: { itemId: 'original' } }]);
    const [quote, body] = row.querySelectorAll('.chat-markdown');

    expect(quote?.textContent).toBe('Earlier [Image #1]');
    expect(quote?.querySelector(pill)).toBeNull();
    expect(sources(body!, pill)).toEqual(['blob:chat/new']);
    expect(body?.textContent).toContain('and [Image #2]');
    expect(row.querySelector(thumb)?.textContent).toBe('1');
});

test('an older message with no valid label keeps the unnumbered strip', async () => {
    const row = await mount([message('See the screenshot', [file('old')])]);

    expect(row.querySelector(thumb)).toBeNull();
    expect(row.querySelector(pill)).toBeNull();
    expect(row.querySelector('button img')?.getAttribute('src')).toBe('blob:chat/old');
    expect(row.querySelector('.chat-markdown')?.textContent).toBe('See the screenshot');
});

test('a pill opens the matching preview and arrows walk only the strip', async () => {
    const row = await mount([message('[Image #1] [Image #2] [Image #1]', [file('a'), file('b')])]);
    await act(async () => row.querySelectorAll<HTMLElement>(pill)[1]!.click());
    const stage = document.querySelector('.lightbox-stage');
    expect(stage?.querySelector('img')?.getAttribute('src')).toBe('blob:chat/b');
    await act(async () => {
        stage!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(stage?.querySelector('img')?.getAttribute('src')).toBe('blob:chat/a');
});
