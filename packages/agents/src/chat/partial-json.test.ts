import { expect, test } from 'bun:test';
import { readPartialJsonStrings } from './partial-json.ts';

test('a field that is written reads complete, the one being written as far as it is', () => {
    expect(readPartialJsonStrings('{"id":"builds","ui":"<Table rows=', ['id', 'ui', 'title'])).toEqual({
        id: { text: 'builds', complete: true },
        ui: { text: '<Table rows=', complete: false },
        title: null
    });
});

test.each(['', ' ', '{', '{"', '{"i', '{"id', '{"id"', '{"id":', '{"id": ', '{}', '[', 'null', '{"id" "x"}', '{id:"x"}', '}'])(
    '%j has no field yet',
    (json) => {
        expect(readPartialJsonStrings(json, ['id'])).toEqual({ id: null });
    }
);

test('only top-level strings count, whatever stands before them', () => {
    const json = ' { "nested" : {"id":"no","list":["}",{"id":"no"}]} , "n":-1.5e3, "flag":true, "none":null, "a, \\"id\\":":"x", "id" : "yes" }';

    expect(readPartialJsonStrings(json, ['id', 'nested', 'n', 'none'])).toEqual({
        id: { text: 'yes', complete: true },
        nested: null,
        n: null,
        none: null
    });
});

test('a text cut at any position reads as a prefix of the whole, and never ends in half a character', () => {
    const text = 'line\n"quoted" \\ / \t\b\f\r é 🎉 \u2028 end';
    // JSON.stringify writes no `\u` escape for these, so the second form spells every character out.
    const escaped = `"${[...Array(text.length).keys()].map((i) => `\\u${text.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')}"`;

    for (const literal of [JSON.stringify(text), escaped, '"\\/\\u00E9"']) {
        const whole = JSON.parse(literal) as string;
        const json = `{"id":"card","ui":${literal},"last":"x"}`;
        const start = json.indexOf(literal);
        let longest = 0;

        for (let cut = 0; cut <= json.length; cut++) {
            const { ui } = readPartialJsonStrings(json.slice(0, cut), ['ui']);

            if (cut <= start) {
                expect(ui).toBeNull();

                continue;
            }

            expect(ui?.complete).toBe(cut >= start + literal.length);
            expect(whole.startsWith(ui?.text ?? '?')).toBe(true);
            expect(ui?.text).not.toMatch(/[\ud800-\udbff]$/);
            expect(ui?.text.length).toBeGreaterThanOrEqual(longest);
            longest = ui?.text.length ?? 0;
        }

        expect(longest).toBe(whole.length);
    }
});

test('an escape JSON does not know is read as written instead of thrown on', () => {
    expect(readPartialJsonStrings('{"id":"a\\q\\uZZZZb"}', ['id'])).toEqual({ id: { text: 'aquZZZZb', complete: true } });
});
