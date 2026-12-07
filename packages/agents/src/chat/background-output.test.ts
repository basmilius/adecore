import { describe, expect, test } from 'bun:test';
import { BACKGROUND_OUTPUT_BYTES, outputTail } from './background-output.ts';

describe('the tail of a row', () => {
    test('a short output stays whole', () => {
        expect(outputTail('done\n')).toEqual({ output: 'done\n', size: 5, truncated: false });
    });

    test('a long output keeps its last 8 KiB and says how long it was', () => {
        const tail = outputTail(`${'a'.repeat(10_000)}end`);

        expect(tail.output).toHaveLength(BACKGROUND_OUTPUT_BYTES);
        expect(tail.output.endsWith('end')).toBe(true);
        expect(tail).toMatchObject({ size: 10_003, truncated: true });
    });

    test('a cut through a character starts after it', () => {
        const tail = outputTail(`${'é'.repeat(BACKGROUND_OUTPUT_BYTES)}x`);

        expect(tail.output.startsWith('�')).toBe(false);
        expect(tail.output.endsWith('éx')).toBe(true);
    });
});
