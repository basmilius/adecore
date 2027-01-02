import { expect, test } from 'bun:test';
import {
    applySnippetTransform,
    compileSnippetTransformFormat,
    createSnippetTransformBudget,
    validateSnippetTransformJobs
} from './snippet-transform-format.ts';
import { MAX_TRANSFORM_CHARACTERS, type SnippetTransformJob } from './snippet-transform-protocol.ts';

function job(value: string, format: string, pattern = '(.*)', flags = '') {
    return { value, pattern, flags, format: compileSnippetTransformFormat(format) };
}

function transform(source: SnippetTransformJob, maximum = MAX_TRANSFORM_CHARACTERS): string {
    return applySnippetTransform(source, maximum, new RegExp(source.pattern, source.flags), createSnippetTransformBudget());
}

for (const [operation, source, expected] of [
    ['upcase', 'hello', 'HELLO'],
    ['downcase', 'HeLLo', 'hello'],
    ['capitalize', 'helloWORLD', 'HelloWORLD'],
    ['camelcase', 'HELLO_world-name', 'hELLOWorldName'],
    ['pascalcase', 'hello_world-name', 'HelloWorldName']
]) {
    test(`transform case ${operation}`, () => expect(transform(job(source!, '${1:/' + operation + '}'))).toBe(expected));
}

test('captures, conditionals, empty groups and escaped format delimiters', () => {
    expect(transform(job('a', '$0/$1/${2}/$99', '(a)'))).toBe('a/a//');
    expect(transform(job('a', '${1:+yes}-${2:-no}-${1:?has:missing}-${2:default}', '(a)(b)?'))).toBe('yes-no-has-default');
    expect(transform(job('', '${1:?a:b}-${1:-empty}', '()'))).toBe('b-empty');
    expect(transform(job('a', '${1:?yes:no}'))).toBe('yes');
    expect(transform(job('abc', 'other', 'z'))).toBe('abc');
});

test('global empty matches advance by a whole Unicode code point', () => {
    expect(transform(job('😀', 'x', '(?:)', 'gu'))).toBe('x😀x');
    expect(transform(job('aaa', '${1:/upcase}', '(a)', 'g'))).toBe('AAA');
});

test('format, input, output and match budgets refuse the whole operation', () => {
    expect(() => compileSnippetTransformFormat('x'.repeat(10001))).toThrow(RangeError);
    expect(() => compileSnippetTransformFormat('$100')).toThrow(RangeError);
    expect(() => compileSnippetTransformFormat('${1:/unknown}')).toThrow(SyntaxError);
    expect(() => compileSnippetTransformFormat('${1:?missing}')).toThrow(SyntaxError);
    expect(() => compileSnippetTransformFormat('$1'.repeat(1001))).toThrow(RangeError);
    expect(() => validateSnippetTransformJobs([job('x'.repeat(100001), 'x')])).toThrow(RangeError);
    expect(() => validateSnippetTransformJobs(Array.from({ length: 1001 }, () => job('a', '$1')))).toThrow(RangeError);
    expect(() => validateSnippetTransformJobs([job('a', '$1', '(', '')])).toThrow(SyntaxError);
    expect(() => validateSnippetTransformJobs([job('a', '$1', '(a)', 'y')])).toThrow(SyntaxError);
    expect(() => validateSnippetTransformJobs([job('a', '$1', '(a)', 'gg')])).toThrow(SyntaxError);
    expect(() => transform(job('a', 'long'), 3)).toThrow(RangeError);
    expect(() => transform(job('x'.repeat(10000), '', '(?:)', 'g'))).toThrow(RangeError);
});

test('case operations preserve word interiors and values without words', () => {
    expect(transform(job('getHTTPResponse', '${1:/pascalcase}'))).toBe('GetHTTPResponse');
    expect(transform(job('ÉTÉ_test', '${1:/camelcase}'))).toBe('éTÉTest');
    expect(transform(job('---', '${1:/camelcase}'))).toBe('---');
    expect(transform(job('value', '${1:-fallback}', 'nomatch'))).toBe('fallback');
    expect(transform(job('a', '\\n \\$ \\/ \\\\'))).toBe('\\n \\$ / \\');
    expect(transform(job('😀', 'x', '(?:)', 'g'))).toBe('x\ud83dx\ude00x');
});

test('conditional strings escape dollars, braces and backslashes separately from format text', () => {
    const bs = String.fromCharCode(92);

    expect(compileSnippetTransformFormat('${1:?a' + bs + '}b:' + bs + '$missing' + bs + bs + '}')).toEqual([
        { kind: 'conditional', index: 1, if: 'a}b', else: '$missing' + bs }
    ]);
    expect(() => compileSnippetTransformFormat('${1:+a' + bs + 'nb}')).toThrow(SyntaxError);
    expect(compileSnippetTransformFormat(bs + bs + ' ' + bs + '/ ' + bs + 'n')).toEqual([{ kind: 'text', text: bs + ' / ' + bs + 'n' }]);
});
