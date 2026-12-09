import { describe, expect, test } from 'bun:test';
import { CHAT_ATTACHMENTS_MAX_COUNT } from '@adecore/agent-contracts';
import { chatStorageKey } from '../storage';
import { EMPTY_DRAFT, flushDrafts, joinDraftText, offerDraft, readDraft, takeBackIntoDraft, takeDraftOffers, writeDraft } from './drafts';

describe('text offered to a chat prompt', () => {
    test('goes under what was typed, never over it', () => {
        expect(joinDraftText('', 'Results')).toBe('Results');
        expect(joinDraftText('Look at this  \n', 'Results')).toBe('Look at this\n\nResults');
    });

    test('a composer on screen takes it, and only the one of that chat', () => {
        const taken: string[] = [];
        const off = takeDraftOffers('chat-a', (text) => taken.push(text));
        const other = takeDraftOffers('chat-b', () => taken.push('wrong'));
        offerDraft('chat-a', 'Results');
        expect(taken).toEqual(['Results']);
        off();
        other();
    });
});

describe('a queued message taken back to edit', () => {
    const upload = (name: string) => ({ name, mime: 'text/plain', data: 'aGVsbG8=' });

    test('fills an empty composer as it was queued', () => {
        const taken = {
            text: 'see @src/a.ts',
            mentions: ['src/a.ts'],
            skills: ['review'],
            chats: ['chat-a'],
            attachments: [upload('a.txt')],
            references: ['view-a']
        };

        expect(takeBackIntoDraft(EMPTY_DRAFT, taken)).toEqual({ draft: { ...taken, quote: '', quoteSource: null }, rejected: [] });
    });

    test('goes above what was typed since, with a blank line between, joins its mentions, chats and files, and leaves the quote in place', () => {
        const current = {
            text: 'and @src/b.ts',
            mentions: ['src/b.ts', 'src/a.ts'],
            skills: [],
            chats: ['chat-b', 'chat-a'],
            attachments: [upload('b.txt')],
            quote: 'The cache is per machine.',
            quoteSource: 'answer-1',
            references: ['node-b']
        };

        const taken = {
            text: 'see @src/a.ts\n',
            mentions: ['src/a.ts'],
            skills: ['review'],
            chats: ['chat-a'],
            attachments: [upload('a.txt')],
            references: ['view-a', 'node-b']
        };

        expect(takeBackIntoDraft(current, taken).draft).toEqual({
            text: 'see @src/a.ts\n\nand @src/b.ts',
            mentions: ['src/a.ts', 'src/b.ts'],
            skills: ['review'],
            chats: ['chat-a', 'chat-b'],
            attachments: [upload('a.txt'), upload('b.txt')],
            quote: 'The cache is per machine.',
            quoteSource: 'answer-1',
            references: ['view-a', 'node-b']
        });
    });

    test('keeps files only up to the per-message limit and names the rest', () => {
        const current = { ...EMPTY_DRAFT, attachments: Array.from({ length: CHAT_ATTACHMENTS_MAX_COUNT - 1 }, (_, i) => upload(`held-${i}.txt`)) };
        const merged = takeBackIntoDraft(current, { ...EMPTY_DRAFT, attachments: [upload('fits.txt'), upload('over.txt')] });
        expect(merged.draft.attachments).toHaveLength(CHAT_ATTACHMENTS_MAX_COUNT);
        expect(merged.draft.attachments[0]?.name).toBe('fits.txt');
        expect(merged.rejected).toEqual([{ name: 'over.txt', reason: `At most ${CHAT_ATTACHMENTS_MAX_COUNT} files per message` }]);
    });
});

test('the source of a quote survives a write and a read', () => {
    writeDraft('chat-quote', { ...EMPTY_DRAFT, text: 'Why?', quote: 'One.', quoteSource: 'answer-1' });
    expect(readDraft('chat-quote')).toMatchObject({ quote: 'One.', quoteSource: 'answer-1' });
    writeDraft('chat-quote', EMPTY_DRAFT);
});

test('the views and nodes picked with # survive a write and a read', () => {
    writeDraft('chat-references', { ...EMPTY_DRAFT, text: 'Draw a sun in #Sketch', references: ['view-sketch'] });
    expect(readDraft('chat-references').references).toEqual(['view-sketch']);
    writeDraft('chat-references', EMPTY_DRAFT);
});

describe('in-memory draft caching and debounced persistence', () => {
    function withFakeStorage(options: { initial?: Record<string, unknown>; maxBytes?: number } = {}) {
        const key = chatStorageKey('drafts');
        const stored = new Map<string, string>();

        if (options.initial !== undefined) {
            stored.set(key, JSON.stringify(options.initial));
        }

        let reads = 0;
        let writes = 0;

        const storage = {
            getItem: (name: string) => {
                reads += 1;

                return stored.get(name) ?? null;
            },
            setItem: (name: string, value: string) => {
                writes += 1;

                if (options.maxBytes !== undefined && value.length > options.maxBytes) {
                    throw new Error('Quota exceeded');
                }

                stored.set(name, value);
            }
        };

        const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const fakeWindow = new EventTarget();
        Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
        Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });

        return {
            key,
            stored,
            fakeWindow,
            counts: () => ({ reads, writes }),
            restore: () => {
                flushDrafts();

                if (previousStorage) {
                    Object.defineProperty(globalThis, 'localStorage', previousStorage);
                } else {
                    delete (globalThis as { localStorage?: unknown }).localStorage;
                }

                if (previousWindow) {
                    Object.defineProperty(globalThis, 'window', previousWindow);
                } else {
                    delete (globalThis as { window?: unknown }).window;
                }
            }
        };
    }

    test('reads storage once, batches rapid writes, and flushes on debounce', async () => {
        const env = withFakeStorage({ initial: { 'chat-a': { text: 'initial' } } });

        try {
            expect(readDraft('chat-a').text).toBe('initial');
            expect(readDraft('chat-a').text).toBe('initial');
            expect(readDraft('chat-b').text).toBe('');
            expect(env.counts()).toEqual({ reads: 1, writes: 0 });

            for (const step of ['h', 'he', 'hel', 'hell', 'hello']) {
                writeDraft('chat-a', { ...EMPTY_DRAFT, text: step });
            }

            expect(readDraft('chat-a').text).toBe('hello');
            expect(env.counts()).toEqual({ reads: 1, writes: 0 });

            await new Promise((resolve) => setTimeout(resolve, 320));

            expect(env.counts()).toEqual({ reads: 1, writes: 1 });
            expect(JSON.parse(env.stored.get(env.key) ?? '{}')).toMatchObject({ 'chat-a': { text: 'hello' } });
        } finally {
            env.restore();
        }
    });

    test('flushes immediately when clearing a draft and on pagehide', () => {
        const env = withFakeStorage();

        try {
            writeDraft('chat-clear', { ...EMPTY_DRAFT, text: 'pending' });
            expect(env.counts().writes).toBe(0);

            writeDraft('chat-clear', EMPTY_DRAFT);
            expect(env.counts().writes).toBe(1);
            expect(JSON.parse(env.stored.get(env.key) ?? '{}')).toEqual({});

            writeDraft('chat-hide', { ...EMPTY_DRAFT, text: 'unsent before close' });
            expect(env.counts().writes).toBe(1);

            env.fakeWindow.dispatchEvent(new Event('pagehide'));
            expect(env.counts().writes).toBe(2);
            expect(JSON.parse(env.stored.get(env.key) ?? '{}')).toMatchObject({ 'chat-hide': { text: 'unsent before close' } });
        } finally {
            env.restore();
        }
    });

    test('drops attachments and keeps text when a flushed write exceeds storage quota', () => {
        const env = withFakeStorage({ maxBytes: 220 });

        try {
            writeDraft('chat-quota', {
                ...EMPTY_DRAFT,
                text: 'keep this text',
                attachments: [{ name: 'big.txt', mime: 'text/plain', data: 'A'.repeat(400) }]
            });
            flushDrafts();

            const saved = JSON.parse(env.stored.get(env.key) ?? '{}') as Record<string, { text?: string; attachments?: unknown[] }>;
            expect(saved['chat-quota']?.text).toBe('keep this text');
            expect(saved['chat-quota']?.attachments).toBeUndefined();
        } finally {
            env.restore();
        }
    });
});
