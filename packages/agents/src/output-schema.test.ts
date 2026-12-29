import { describe, expect, test } from 'bun:test';
import type { ChatStructuredOutput } from '@adecore/agent-contracts';
import { z } from 'zod';
import { checkOutput, jsonAnswer, outputSchemaProblem, readOutputSchema, structuredOutputOf } from './output-schema.ts';

function object(properties: Record<string, unknown>, rest: Record<string, unknown> = {}): Record<string, unknown> {
    return { type: 'object', properties, ...rest };
}

/* What is wrong with `value` under `rule`, as one property of the answer. */
function errorsOf(rule: unknown, value: unknown, rest: Record<string, unknown> = {}): readonly string[] {
    const schema = object({ at: rule }, rest);
    expect(outputSchemaProblem(schema)).toBeNull();
    const output = structuredOutputOf(schema, { value: { at: value } });

    return output.state === 'invalid' ? output.errors : [];
}

/* Holds a value to `leaf` two to the power of `levels` times, in a schema of little more than a kilobyte. */
function doubled(leaf: unknown, levels: number): { at: unknown; rest: Record<string, unknown> } {
    const $defs: Record<string, unknown> = { d0: leaf };

    for (let i = 1; i <= levels; i++) {
        $defs[`d${i}`] = { allOf: [{ $ref: `#/$defs/d${i - 1}` }, { $ref: `#/$defs/d${i - 1}` }] };
    }

    return { at: { $ref: `#/$defs/d${levels}` }, rest: { $defs } };
}

/* A value in as many arrays as `levels`, each with a second item. */
function wrapped(value: unknown, levels: number): unknown {
    let whole = value;

    for (let i = 0; i < levels; i++) {
        whole = [whole, 1];
    }

    return whole;
}

const TOO_MUCH = ['/: takes too much work to check'];

describe('a schema a turn can answer in', () => {
    test('is taken as a copy, so a later change of the caller does not reach it', () => {
        const given = object({ name: { type: 'string' } });
        const read = readOutputSchema(given);
        given.type = 'array';

        expect(read).toEqual({ schema: object({ name: { type: 'string' } }) });
    });

    test('is what zod writes for an ordinary object', () => {
        const schema = z.toJSONSchema(
            z.object({
                verdict: z.enum(['accept', 'reject']),
                at: z.string().max(40).optional(),
                score: z.int().min(0).max(10).nullable(),
                reasons: z.array(z.object({ text: z.string(), weight: z.number().default(1) })).min(1),
                more: z.record(z.string(), z.union([z.string(), z.boolean()]))
            })
        );

        expect(outputSchemaProblem(schema)).toBeNull();
        const value = { verdict: 'accept', score: null, reasons: [{ text: 'fine', weight: 2 }], more: { ok: true } };
        expect(structuredOutputOf(schema, { value })).toEqual({ state: 'valid', value });
    });

    const refused: [string, unknown, string][] = [
        ['no object', 'text', 'root'],
        ['nothing', undefined, 'root'],
        ['a list at its root', { type: 'array', items: {} }, 'root'],
        ['no type at its root', { properties: {} }, 'root'],
        ['an unknown type', object({ at: { type: 'nonsense' } }), '#/properties/at/type'],
        ['a keyword of the wrong kind', object({ at: { minLength: '3' } }), '#/properties/at/minLength'],
        ['a pattern', object({ at: { type: 'string', pattern: '^(a+)+$' } }), '#/properties/at/pattern is not supported'],
        ['patternProperties', object({}, { patternProperties: { '^(a+)+$': {} } }), '#/patternProperties is not supported'],
        ['a keyword nobody knows', object({ at: { requierd: [] } }), 'requierd is not supported'],
        ['the old form of a tuple', object({ at: { items: [{}] } }), '#/properties/at/items must be a schema'],
        ['a remote reference', object({ at: { $ref: 'https://example.com/schema.json' } }), 'inside this one'],
        ['a reference to nothing', object({ at: { $ref: '#/$defs/gone' } }), 'inside this one'],
        ['a reference to what is no schema', object({ at: { $ref: '#/required' } }, { required: ['at'] }), 'inside this one'],
        ['a reference to a boolean that is no schema', object({ at: { $ref: '#/uniqueItems' } }, { uniqueItems: true }), 'inside this one'],
        ['a reference to a value of default', object({ at: { $ref: '#/default' } }, { default: false }), 'inside this one'],
        ['a type named twice', object({ at: { type: ['string', 'string'] } }), '#/properties/at/type'],
        ['a reference into the prototype', object({ at: { $ref: '#/constructor' } }), 'inside this one'],
        ['more than it may weigh', object({ at: { description: 'x'.repeat(17_000) } }), 'larger than 16 KiB']
    ];

    for (const [name, schema, problem] of refused) {
        test(`is not one with ${name}`, () => {
            expect(outputSchemaProblem(schema)).toContain(problem);
        });
    }

    test('is not one that nests too deep or refers to itself as an object', () => {
        let deep: Record<string, unknown> = {};

        for (let i = 0; i < 40; i++) {
            deep = { not: deep };
        }

        const circular = object({});
        circular.properties = { again: circular };

        expect(outputSchemaProblem(object({ deep }))).toContain('nests deeper');
        expect(outputSchemaProblem(circular)).toContain('not JSON');
    });
});

describe('an answer held to its schema', () => {
    const cases: [string, unknown, unknown[], unknown[]][] = [
        ['type', { type: ['string', 'null'] }, ['a', null], [1, {}, []]],
        ['integer', { type: 'integer' }, [1, -3, 2.0], [1.5, '1']],
        ['number', { type: 'number' }, [1, 1.5], [null]],
        ['enum', { enum: ['a', 1, null, { x: 1, y: 2 }] }, ['a', 1, null, { y: 2, x: 1 }], ['b', '1', { x: 1 }]],
        ['const', { const: false }, [false], [0, null]],
        ['string length', { minLength: 1, maxLength: 2 }, ['a', '😀😀'], ['', 'abc']],
        ['range', { minimum: 1, exclusiveMaximum: 3 }, [1, 2.9], [0, 3]],
        ['open range', { exclusiveMinimum: 1, maximum: 3 }, [1.1, 3], [1, 4]],
        ['multipleOf', { multipleOf: 0.1 }, [0.3, 7, 0], [0.35, 10_000_000_000.05]],
        ['list length', { minItems: 1, maxItems: 2 }, [[1], [1, 2]], [[], [1, 2, 3]]],
        ['items', { items: { type: 'string' } }, [[], ['a']], [['a', 1]]],
        ['a tuple', { prefixItems: [{ type: 'string' }], items: false }, [['a'], []], [[1], ['a', 'b']]],
        [
            'uniqueItems',
            { uniqueItems: true },
            [[1, '1', { a: 1 }]],
            [
                [
                    { a: 1, b: 2 },
                    { b: 2, a: 1 }
                ]
            ]
        ],
        ['required', { required: ['a'] }, [{ a: null }], [{}, { b: 1 }]],
        ['a closed object', { properties: { a: {} }, additionalProperties: false }, [{}, { a: 1 }], [{ b: 1 }]],
        ['other properties', { additionalProperties: { type: 'number' } }, [{ a: 1 }], [{ a: 'x' }]],
        ['property count', { minProperties: 1, maxProperties: 1 }, [{ a: 1 }], [{}, { a: 1, b: 1 }]],
        ['propertyNames', { propertyNames: { maxLength: 1 } }, [{ a: 1 }], [{ ab: 1 }]],
        ['anyOf', { anyOf: [{ type: 'string' }, { minimum: 5 }] }, ['a', 6], [4]],
        ['oneOf', { oneOf: [{ minimum: 1 }, { minimum: 5 }] }, [2], [0, 6]],
        ['allOf', { allOf: [{ minimum: 1 }, { maximum: 5 }] }, [2], [0, 6]],
        ['not', { not: { type: 'string' } }, [1], ['a']],
        ['a rule for another type', { minLength: 3, minimum: 3, minItems: 3 }, [true, null], []],
        ['never', false, [], [1]]
    ];

    for (const [name, rule, valid, invalid] of cases) {
        test(name, () => {
            for (const value of valid) {
                expect(errorsOf(rule, value)).toEqual([]);
            }

            for (const value of invalid) {
                expect(errorsOf(rule, value)).not.toEqual([]);
            }
        });
    }

    test('says where each problem is', () => {
        const schema = object({ list: { items: object({ 'a/b': { type: 'string' } }, { required: ['id'] }) } }, { required: ['name'] });

        expect(structuredOutputOf(schema, { value: { list: [{ 'a/b': 1, id: 1 }, {}] } })).toEqual({
            state: 'invalid',
            errors: ['/: must have "name"', '/list/0/a~1b: must be string', '/list/1: must have "id"'],
            value: { list: [{ 'a/b': 1, id: 1 }, {}] }
        });
    });

    test('follows a reference, also one a schema makes to itself', () => {
        const node = object({ next: { $ref: '#/$defs/node' }, name: { type: 'string' } }, { required: ['name'] });
        const rest = { $defs: { node } };

        expect(errorsOf({ $ref: '#/$defs/node' }, { name: 'a', next: { name: 'b' } }, rest)).toEqual([]);
        expect(errorsOf({ $ref: '#/$defs/node' }, { name: 'a', next: {} }, rest)).toEqual(['/at/next: must have "name"']);
    });

    test('follows a reference to a boolean schema, and to one under an escaped name', () => {
        const rest = { $defs: { 'a/b~c': false } };

        expect(errorsOf({ $ref: '#/$defs/a~1b~0c' }, 1, rest)).toEqual(['/at: is not allowed']);
        expect(errorsOf({ $ref: '#/%24defs/a~1b~0c' }, 1, rest)).toEqual(['/at: is not allowed']);
    });

    test('reads a property named after one of the prototype as any other', () => {
        const value = JSON.parse('{"__proto__": 1}') as unknown;

        expect(errorsOf({ properties: { a: {} }, additionalProperties: false }, value)).toEqual(['/at/__proto__: is not allowed']);
        expect(errorsOf({ required: ['toString'] }, {})).toEqual(['/at: must have "toString"']);
    });

    test('gives up on a schema that asks for endless work', () => {
        const $defs: Record<string, unknown> = { d0: {} };

        for (let i = 1; i <= 60; i++) {
            $defs[`d${i}`] = { allOf: [{ $ref: `#/$defs/d${i - 1}` }, { $ref: `#/$defs/d${i - 1}` }] };
        }

        expect(errorsOf({ $ref: '#/$defs/d60' }, 1, { $defs })).toEqual(['/: takes too much work to check']);
        expect(errorsOf({ $ref: '#/$defs/loop' }, 1, { $defs: { loop: { $ref: '#/$defs/loop' } } })).toEqual(['/: takes too much work to check']);
    });

    test('takes a list as deep as an answer may nest, however many schemas each node is held to', () => {
        const node = object({ next: { anyOf: [{ type: 'null' }, { allOf: [{ $ref: '#/$defs/node' }] }] } }, { required: ['next'] });
        const list = (nodes: number, end: unknown): unknown => (nodes === 0 ? end : { next: list(nodes - 1, end) });
        const rest = { $defs: { node } };

        expect(errorsOf({ $ref: '#/$defs/node' }, list(255, null), rest)).toEqual([]);
        expect(errorsOf({ $ref: '#/$defs/node' }, list(255, 1), rest)).toHaveLength(1);
        expect(errorsOf({ $ref: '#/$defs/node' }, list(256, null), rest)).toEqual(['/: nests deeper than 256 values']);
    });

    test('compares with const and enum only up to the first difference', () => {
        let looks = 0;

        const watched = new Proxy([wrapped('x'.repeat(20_000), 240), 1], {
            get: (target, name) => {
                // The rules on a list ask for its length whether there are any or not.
                looks += name === 'length' ? 0 : 1;

                return Reflect.get(target, name);
            }
        });

        for (const leaf of [{ const: 1 }, { enum: [1, 'x', null, {}] }]) {
            looks = 0;
            const { at, rest } = doubled(leaf, 20);

            // Each comparison is one step and never enters the value, so what giving up costs is the steps and nothing more.
            expect(checkOutput(object({ at }, rest), { at: watched })).toEqual({ errors: TOO_MUCH, steps: 500_001 });
            expect(looks).toBe(0);
        }

        expect(checkOutput(object({ at: { const: [2, 'x'.repeat(5000)] } }), { at: [1, 'x'.repeat(5000)] }).steps).toBeLessThan(10);
        expect(checkOutput(object({ at: { const: 'x'.repeat(5000) } }), { at: 'x'.repeat(5000) }).steps).toBeGreaterThanOrEqual(5000 / 50);
    });

    test('writes the text of nested items once, and counts it each time it does', () => {
        const long = 'x'.repeat(100_000);
        const steps = (rule: unknown, value: unknown, rest: Record<string, unknown> = {}) => checkOutput(object({ at: rule }, rest), { at: value }).steps;

        // The levels add their own few steps, never the length of the string again.
        const flat = steps({ uniqueItems: true }, wrapped(long, 1));
        const deep = steps({ uniqueItems: true }, wrapped(long, 240));
        expect(flat).toBeGreaterThanOrEqual((2 * long.length) / 50);
        expect(deep - flat).toBeLessThan(240 * 5);

        // Items that have to be unique at every level are written at every level.
        const tree = { $defs: { tree: { uniqueItems: true, items: { $ref: '#/$defs/tree' } } } };
        expect(steps({ $ref: '#/$defs/tree' }, wrapped(long, 100), tree)).toBeGreaterThanOrEqual((100 * long.length) / 50);
        expect(errorsOf({ $ref: '#/$defs/tree' }, wrapped(long, 240), tree)).toEqual(TOO_MUCH);
    });

    test('counts what it reads of a text, and what sorting long names takes', () => {
        const names = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${'y'.repeat(1000)}${i}`, i]));

        expect(checkOutput(object({ at: { maxLength: 1 } }), { at: '\u{1F600}'.repeat(50_000) }).steps).toBeGreaterThanOrEqual(100_000 / 50);
        expect(checkOutput(object({ at: { uniqueItems: true } }), { at: [names] }).steps).toBeGreaterThan((3 * 100 * 1000) / 50);
    });

    test('counts every key and item it looks at, so a wide answer is given up on as soon as a small one', () => {
        const wide = Array.from({ length: 1000 }, (_, i) => i);
        const values = [wide, Object.fromEntries(wide.map((i) => [`key${i}`, i]))];

        for (const [i, leaf] of [{ items: true }, { additionalProperties: true }].entries()) {
            const $defs: Record<string, unknown> = { d0: leaf };

            for (let level = 1; level <= 20; level++) {
                $defs[`d${level}`] = { allOf: [{ $ref: `#/$defs/d${level - 1}` }, { $ref: `#/$defs/d${level - 1}` }] };
            }

            let looks = 0;
            const watched = new Proxy(values[i]!, {
                get: (target, name) => {
                    looks += 1;

                    return Reflect.get(target, name);
                },
                getOwnPropertyDescriptor: (target, name) => {
                    looks += 1;

                    return Reflect.getOwnPropertyDescriptor(target, name);
                }
            });

            expect(errorsOf({ $ref: '#/$defs/d20' }, watched, { $defs })).toEqual(['/: takes too much work to check']);
            expect(looks).toBeGreaterThan(1000);
            expect(looks).toBeLessThan(2_000_000);
        }
    });

    test('names a bounded number of problems, each of a bounded length', () => {
        expect(errorsOf({ items: { type: 'string' } }, Array(500).fill(1))).toHaveLength(20);
        expect(errorsOf({ additionalProperties: false }, { ['x'.repeat(10_000)]: 1 })[0]!.length).toBe(500);
    });

    test('cuts no character in half, in an error of its own or in one of a CLI', () => {
        // Each has the first half of an emoji as its 500th unit.
        const said = `${'x'.repeat(499)}😀`;
        const name = `${'x'.repeat(500 - '/at/'.length - 1)}😀`;

        expect(structuredOutputOf(object({}), { errors: [said], value: 1 })).toEqual({ state: 'invalid', errors: ['x'.repeat(499)], value: 1 });
        expect(errorsOf({ additionalProperties: false }, { [name]: 1 })).toEqual([`/at/${name.slice(0, -2)}`]);
        expect(errorsOf({ propertyNames: false }, { [said]: 1 })[0]).not.toMatch(/[\uD800-\uDBFF]$/);
    });

    test('keeps no number that JSON would write as null, whatever the schema says of it', () => {
        for (const text of ['{"at":1e999}', '{"at":[{"deep":-1e999}]}']) {
            const answer = jsonAnswer(text);
            const invalid: ChatStructuredOutput = { state: 'invalid', errors: ['/: holds a number that is not finite'] };

            expect(structuredOutputOf(object({ at: { type: ['number', 'array'] } }), answer)).toEqual(invalid);
            expect(structuredOutputOf(object({}), answer)).toEqual(invalid);
        }
    });

    test('holds what a CLI says of an answer to the same number and length', () => {
        const said = Array.from({ length: 30 }, (_, i) => `${i}: ${'x'.repeat(10_000)}`);
        const kept = said.slice(0, 20).map((error) => error.slice(0, 500));
        const large = 'x'.repeat(1024 * 1024);

        expect(structuredOutputOf(object({}), { errors: said, value: 1 })).toEqual({ state: 'invalid', errors: kept, value: 1 });
        expect(structuredOutputOf(object({}), { errors: said, value: large })).toEqual({
            state: 'invalid',
            errors: [...kept.slice(0, 19), '/: is larger than 1 MiB']
        });
    });

    test('says of a schema it cannot read that the answer was not checked', () => {
        expect(checkOutput({ type: 'object', pattern: 'a' }, {})).toEqual({
            errors: ['/: could not be checked (#/pattern is not supported)'],
            steps: 0
        });
    });

    test('keeps no answer that nests too deep or is too large, also where no rule is about it', () => {
        let deep: unknown = 1;

        for (let i = 0; i < 50_000; i++) {
            deep = [deep];
        }

        const large = { at: 'x'.repeat(1024 * 1024) };

        expect(structuredOutputOf(object({}), { value: { deep } })).toEqual({ state: 'invalid', errors: ['/: nests deeper than 256 values'] });
        expect(structuredOutputOf(object({}), { value: large })).toEqual({ state: 'invalid', errors: ['/: is larger than 1 MiB'] });
        expect(structuredOutputOf(object({}), { errors: ['too short'], value: { deep } })).toEqual({
            state: 'invalid',
            errors: ['too short', '/: nests deeper than 256 values']
        });
    });
});

test('a turn without an answer is missing one, and an answer the CLI turned down is invalid with its reason', () => {
    expect(structuredOutputOf(object({}), undefined)).toEqual({ state: 'missing' });
    expect(structuredOutputOf(object({}), { errors: ['too short'], value: 1 })).toEqual({ state: 'invalid', errors: ['too short'], value: 1 });
});

test('an answer given as text has to be JSON and nothing else', () => {
    expect(jsonAnswer(' {"a":1}\n')).toEqual({ value: { a: 1 } });
    expect(jsonAnswer('  ')).toBeUndefined();
    expect(jsonAnswer('Sure: {"a":1}')).toMatchObject({ errors: [expect.stringContaining('is not JSON')], value: 'Sure: {"a":1}' });
});
