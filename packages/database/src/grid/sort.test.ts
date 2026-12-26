import { describe, expect, test } from 'bun:test';
import { sortStateOf } from './sort.ts';

describe('sortStateOf', () => {
    test('gives the direction and the place counted from one', () => {
        const sorts = [
            { column: 'a', direction: 'asc' as const },
            { column: 'b', direction: 'desc' as const }
        ];

        expect(sortStateOf(sorts, 'b')).toEqual({ direction: 'desc', position: 2 });
        expect(sortStateOf(sorts, 'z')).toBeNull();
    });
});
