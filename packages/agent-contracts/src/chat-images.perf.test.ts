import { describe, expect, it } from 'bun:test';
import { attachmentTokenRanges } from './chat-images.ts';

describe('attachment labels', () => {
    it('reads one line of 8,000 labels among code spans and links in a few milliseconds', () => {
        const piece = '`a` [Image #1] `b`[c](d) ';
        const line = piece.repeat(8000);
        const rounds = 20;
        let found = 0;
        const start = performance.now();

        for (let i = 0; i < rounds; i++) {
            found += attachmentTokenRanges(line, { images: 1, files: 1 }).length;
        }

        // Walking every code span of the line for each label took about 140 ms a round here; this bound is 15 ms.
        expect(performance.now() - start).toBeLessThan(rounds * 15);
        expect(found).toBe(rounds * 8000);
    });

    it('reads backtick runs that never close without looking ahead for each', () => {
        // Every run has a length of its own, so none pairs: a search to the end for each would be quadratic.
        const line = Array.from({ length: 600 }, (_, i) => `${'`'.repeat(i + 1)} [File #1] `).join('');
        const start = performance.now();
        const ranges = attachmentTokenRanges(line, { images: 1, files: 1 });

        expect(performance.now() - start).toBeLessThan(50);
        expect(ranges).toHaveLength(600);
    });
});
