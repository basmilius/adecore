import { describe, expect, test } from 'bun:test';
import type { ChatAssistantItem, ChatUserItem } from '@adecore/agent-contracts';
import type { Referables } from '../../host/references';
import { rowClipboardChips, withImageLabels } from './chip-clipboard';

const items: Referables['items'] = [{ id: 'view-sketch', name: 'Sketch', kind: 'drawing', group: 'views' }];

describe('rowClipboardChips', () => {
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

describe('withImageLabels', () => {
    test('each pill copies as the label of its number', () => {
        expect(
            withImageLabels('see [image] and [image]!', [
                { from: 16, to: 23, n: 1 },
                { from: 4, to: 11, n: 2 }
            ])
        ).toBe('see [Image #2] and [Image #1]!');
    });

    test('a text without pills stays as it is', () => {
        expect(withImageLabels('plain', [])).toBe('plain');
    });
});
