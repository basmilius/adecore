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

    it('reads an unfinished link once, whatever stands between its parenthesis and the end', () => {
        // The proof of the review: with 32,000 spaces one reading took 731 ms, four times as long for each doubling.
        const tails = [`${' '.repeat(64_000)}x `, `x${' '.repeat(64_000)}"`, `<${'a'.repeat(64_000)}`, `x "${'a '.repeat(32_000)}`, '(a'.repeat(32_000)];

        for (const tail of tails) {
            const start = performance.now();
            const ranges = attachmentTokenRanges(`[File #1](${tail}`, { images: 1, files: 1 });

            expect(performance.now() - start).toBeLessThan(40);
            expect(ranges).toEqual([{ from: 0, to: 9, n: 1, kind: 'file' }]);
        }
    });

    it('reads many unfinished links on one line without starting over for each', () => {
        // Each with how many of its labels name a file: all of them, but for the link whose name is defined.
        const pieces: Array<[string, number]> = [
            [`[File #1](${' '.repeat(40)}x `, 8000],
            ['[File #1](a(b ', 8000],
            ['[File #1](x "t ', 8000],
            ['[File #1](<a ', 8000],
            ['[a][File #1][c] ', 8000],
            ['[File #1][b] ', 0]
        ];

        for (const [piece, named] of pieces) {
            const line = `${piece.repeat(8000)}\n\n[b]: /abc`;
            const start = performance.now();
            const ranges = attachmentTokenRanges(line, { images: 1, files: 1 });

            expect(performance.now() - start).toBeLessThan(150);
            expect(ranges).toHaveLength(named);
        }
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
