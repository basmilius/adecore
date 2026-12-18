import { describe, expect, test } from 'bun:test';
import type { ChatAssistantItem, ChatUserItem } from '@adecore/agent-contracts';
import type { Referable, Referables } from '../../host/references';
import { rowClipboardChips, withPillLabels } from './chip-clipboard';

const items: Referables['items'] = [{ id: 'view-sketch', name: 'Sketch', kind: 'drawing', group: 'views' }];

describe('rowClipboardChips', () => {
    test('a reply carries the id its link names, never another of the same name', () => {
        const twins: Referable[] = [
            { id: 'chat-a', name: 'General', kind: 'chat', group: 'views' },
            { id: 'chat-b', name: 'General', kind: 'chat', group: 'views' }
        ];

        const item = { id: 'reply', kind: 'assistant', turnId: 'turn', createdAt: 2, text: 'Asked [General](#chat-b).', streaming: false } as const;

        expect(rowClipboardChips({ kind: 'assistant', id: item.id, item }, item.text, { items: twins, referenced: [{ id: 'chat-a', at: 1 }] })).toMatchObject({
            text: 'Asked #General.',
            references: [{ id: 'chat-b', name: 'General' }]
        });
    });

    test('a message of the person carries the files, skills and views it picked', () => {
        const item = {
            id: 'asked',
            kind: 'user',
            turnId: 'turn',
            createdAt: 0,
            text: 'Fix @src/main.ts with $review, see #Sketch',
            mentions: ['src/main.ts'],
            skills: ['review'],
            references: ['view-sketch']
        } as ChatUserItem;

        expect(rowClipboardChips({ kind: 'user', id: item.id, item }, item.text, { items })).toEqual({
            text: item.text,
            mentions: ['src/main.ts'],
            skills: ['review'],
            references: [{ id: 'view-sketch', name: 'Sketch' }]
        });
    });

    test('a reply carries the views it names', () => {
        const item = { id: 'answered', kind: 'assistant', turnId: 'turn', createdAt: 1, text: 'I drew in #Sketch.', streaming: false } as ChatAssistantItem;
        expect(rowClipboardChips({ kind: 'assistant', id: item.id, item }, item.text, { items }).references).toEqual([{ id: 'view-sketch', name: 'Sketch' }]);
    });

    test('any other row is only its text', () => {
        expect(rowClipboardChips({ kind: 'note', id: 'note', level: 'info', text: 'See #Sketch' }, 'See #Sketch', { items })).toEqual({
            text: 'See #Sketch',
            mentions: [],
            skills: [],
            references: []
        });
    });
});

describe('withPillLabels', () => {
    test('each pill copies as the label of its number', () => {
        expect(
            withPillLabels('see [image] and [image]!', [
                { from: 16, to: 23, n: 1, kind: 'image' },
                { from: 4, to: 11, n: 2, kind: 'image' }
            ])
        ).toBe('see [Image #2] and [Image #1]!');
    });

    test('a pill of a file copies as the label of a file, beside a picture under the same number', () => {
        expect(
            withPillLabels('put [image] in [file] and [file]', [
                { from: 4, to: 11, n: 1, kind: 'image' },
                { from: 15, to: 21, n: 1, kind: 'file' },
                { from: 26, to: 32, n: 2, kind: 'file' }
            ])
        ).toBe('put [Image #1] in [File #1] and [File #2]');
    });

    test('a text without pills stays as it is', () => {
        expect(withPillLabels('plain', [])).toBe('plain');
    });
});
