import { expect, test } from 'bun:test';
import { holdLiftsIn, PROMPT_HOLD_PAUSE_MS } from './prompt-hold';

test('the hold says when it lifts', () => {
    expect(holdLiftsIn({ typedAt: 1000, composing: false }, 1500)).toBe(PROMPT_HOLD_PAUSE_MS - 500);
    expect(holdLiftsIn({ typedAt: 1000, composing: false }, 9000)).toBe(0);
    expect(holdLiftsIn({ typedAt: null, composing: false }, 1500)).toBeNull();
    expect(holdLiftsIn({ typedAt: 1000, composing: true }, 1500)).toBeNull();
});
