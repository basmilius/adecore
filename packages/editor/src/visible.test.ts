import { describe, expect, test } from 'bun:test';
import { mountEditor } from './testing.ts';

describe('getVisibleRange', () => {
    test('runs from the start of the first line in view to the end of the last', () => {
        const { editor } = mountEditor({ text: 'one\ntwo\nthree' });
        expect(editor.getVisibleRange()).toEqual({ start: { line: 0, character: 0 }, end: { line: 2, character: 5 } });
        editor.dispose();
    });
});
