import { expect, test } from 'bun:test';
import { knownRowHeights, rememberRowHeights } from './row-heights';

test('a thread is known at the width it was drawn at, and only there', () => {
    rememberRowHeights('width', 800, ['a', 'b'], (id) => (id === 'a' ? 40 : 90));
    expect(knownRowHeights('width', 800)).toEqual(
        new Map([
            ['a', 40],
            ['b', 90]
        ])
    );
    expect(knownRowHeights('width', 600)).toBeNull();
    expect(knownRowHeights('never drawn', 800)).toBeNull();
});

test('a row that was never measured, or measured while hidden, is not known', () => {
    rememberRowHeights('partly', 800, ['a', 'b', 'c'], (id) => ({ b: 0, c: 90 })[id]);
    expect(knownRowHeights('partly', 800)).toEqual(new Map([['c', 90]]));

    // A thread that never showed leaves what was known of it.
    rememberRowHeights('partly', 800, ['c'], () => 0);
    expect(knownRowHeights('partly', 800)).toEqual(new Map([['c', 90]]));
});

test('memory holds the last rows of the threads drawn last', () => {
    const ids = Array.from({ length: 5000 }, (_, index) => `row-${index}`);
    rememberRowHeights('long', 800, ids, () => 40);
    const known = knownRowHeights('long', 800)!;
    expect(known.size).toBeLessThan(500);
    expect(known.has('row-4999')).toBe(true);
    expect(known.has('row-0')).toBe(false);

    for (let i = 0; i < 1000; i += 1) {
        rememberRowHeights(`thread-${i}`, 800, ['a'], () => 40);
    }

    expect(knownRowHeights('long', 800)).toBeNull();
    expect(knownRowHeights('thread-999', 800)).not.toBeNull();
});
