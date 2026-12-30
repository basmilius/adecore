import { expect, test } from 'bun:test';
import { escapeRegExp, isHighSurrogate, isLowSurrogate } from './text.ts';

test('tells the two halves of a surrogate pair apart from a code unit that stands alone', () => {
    const pair = '😀';

    expect(isHighSurrogate(pair.charCodeAt(0))).toBe(true);
    expect(isLowSurrogate(pair.charCodeAt(1))).toBe(true);
    expect(isHighSurrogate(pair.charCodeAt(1))).toBe(false);
    expect(isLowSurrogate(pair.charCodeAt(0))).toBe(false);
    expect(isHighSurrogate('a'.charCodeAt(0)) || isLowSurrogate('a'.charCodeAt(0))).toBe(false);
});

test('escapes text so a pattern matches it literally, also under the u flag', () => {
    const text = 'a.b*c+d?e^f$g{h}(i)|[j]\\k/l-m';

    for (const flags of ['', 'u']) {
        expect(new RegExp(`^${escapeRegExp(text)}$`, flags).test(text)).toBe(true);
    }

    expect(new RegExp(escapeRegExp('a.b')).test('axb')).toBe(false);
});
