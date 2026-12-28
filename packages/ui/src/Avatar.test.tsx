import { describe, expect, test } from 'bun:test';
import { initialsOf } from './initials.ts';

describe('initials', () => {
    test('take the first two words that start with a capital', () => {
        expect(initialsOf('Sanne de Vries')).toBe('SV');
        expect(initialsOf('Jan Willem van den Berg')).toBe('JW');
    });

    test('fall back to the first letter, in capitals', () => {
        expect(initialsOf('mama')).toBe('M');
        expect(initialsOf('  jan dekker ')).toBe('J');
        expect(initialsOf('')).toBe('');
    });

    test('keep a letter outside the basic plane whole', () => {
        expect(initialsOf('𝐀da Lovelace')).toBe('𝐀L');
        expect(initialsOf('Émile Zola')).toBe('ÉZ');
    });
});
