import { describe, expect, test } from 'bun:test';
import { isImeKey } from './ime-key';

describe('isImeKey', () => {
    test('is true while composing, for keyCode 229 and for the key Process', () => {
        expect(isImeKey({ key: 'a', isComposing: true })).toBe(true);
        expect(isImeKey({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(true);
        expect(isImeKey({ key: 'Process' })).toBe(true);
    });

    test('is false for an ordinary key', () => {
        expect(isImeKey({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(false);
        expect(isImeKey({ key: 'a' })).toBe(false);
    });
});
