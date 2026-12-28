import { describe, expect, test } from 'bun:test';
import { splitThought, thoughtLine } from './thought';

describe('splitThought', () => {
    test('folds to its first sentence and opens to the rest', () => {
        expect(splitThought('The test in `chat.test.ts` fails.\n\nIt **races** the [outbox](https://bas.dev).')).toEqual({
            title: 'The test in chat.test.ts fails.',
            body: 'It **races** the [outbox](https://bas.dev).'
        });
    });

    test('folds to the heading it opens with, also after blank lines', () => {
        expect(splitThought('\n\n  **Reading the outbox**  \nIt holds two entries.')).toEqual({ title: 'Reading the outbox', body: 'It holds two entries.' });
    });

    test('has nothing to open when the line says it all', () => {
        expect(splitThought('The entry is written first')).toEqual({ title: 'The entry is written first', body: '' });
        expect(splitThought('  \n ')).toEqual({ title: '', body: '' });
    });

    test('keeps a sentence that ends inside a mark whole in what it opens to', () => {
        expect(splitThought('**The outbox runs first. Then** the task settles.')).toEqual({
            title: 'The outbox runs first.',
            body: '**The outbox runs first. Then** the task settles.'
        });
    });

    test('is not a heading when the bold is only part of the line', () => {
        expect(splitThought('**Note** that the outbox runs first.').title).toBe('Note that the outbox runs first.');
    });
});

describe('thoughtLine', () => {
    test('is the last heading, the stretch the model is on', () => {
        expect(thoughtLine('**Reading the test**\nIt fails.\n\n**Checking the outbox**\nThe entry comes first.')).toBe('Checking the outbox');
    });

    test('takes a heading that just closed at the end of a streaming thought', () => {
        expect(thoughtLine('Some words.\n\n**Running the suite**')).toBe('Running the suite');
    });

    test('ignores a heading still being written', () => {
        expect(thoughtLine('The entry is written first. So it races.\n\n**Running the')).toBe('The entry is written first.');
    });

    test('is the first sentence of a thought without headings', () => {
        expect(thoughtLine('The outbox entry is written before the task settles, so the wake races. I will check `a.ts` next.')).toBe(
            'The outbox entry is written before the task settles, so the wake races.'
        );
    });

    test('keeps a file name and a number whole', () => {
        expect(thoughtLine('Version 1.5 of a.ts breaks it? Then revert.')).toBe('Version 1.5 of a.ts breaks it?');
    });

    test('is all of it while no sentence has ended', () => {
        expect(thoughtLine('Looking at the outbox')).toBe('Looking at the outbox');
        expect(thoughtLine('')).toBe('');
    });
});
