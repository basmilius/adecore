import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { CodedError } from '../coded-error.ts';
import { ToolRefusal, defineTool, defineToolkit, parseToolInput, requiredField } from './tool.ts';

const write = defineTool('note', {
    name: 'note_write',
    description: 'Writes a note.',
    input: z.object({
        text: requiredField('note_write needs text'),
        tail: z.number().int().optional()
    }),
    async run(input) {
        return [`written\t${input.text}\t${input.tail ?? '-'}`];
    }
});

async function refusalOf(run: () => unknown): Promise<ToolRefusal> {
    try {
        await run();
    } catch (e) {
        if (e instanceof ToolRefusal) {
            return e;
        }

        throw e;
    }

    throw new Error('The call was not refused');
}

describe('defineTool', () => {
    test('a tool keeps its toolkit and gets empty annotations by default', () => {
        expect(write.toolkit).toBe('note');
        expect(write.annotations).toEqual({});
    });

    test('a name that is not lower snake case is a mistake in the code', () => {
        expect(() => defineTool('note', { ...write, name: 'note-write' })).toThrow('lower snake case');
    });

    test('an input field no MCP schema can describe is a mistake in the code', () => {
        const spec = { name: 'note_read', description: 'Reads a note.', input: z.object({ value: z.unknown() }), run: async () => [] };
        expect(() => defineTool('note', spec)).toThrow('note_read: value takes a value of no one JSON type');
    });
});

describe('defineToolkit', () => {
    test('refuses a tool of another toolkit and two tools of one name', () => {
        expect(() => defineToolkit('link', [write])).toThrow('belongs to note');
        expect(() => defineToolkit('note', [write, write])).toThrow('two tools named note_write');
    });
});

describe('parseToolInput', () => {
    test('a tool runs on the input it checked', async () => {
        expect(await write.run(parseToolInput(write, { text: 'Hi', tail: 3 }), {})).toEqual(['written\tHi\t3']);
    });

    test('a null field counts as left out', () => {
        expect(parseToolInput(write, { text: 'Hi', tail: null })).toEqual({ text: 'Hi' });
    });

    test('a field the tool does not have is refused with the fields it does', async () => {
        const refusal = await refusalOf(() => parseToolInput(write, { text: 'Hi', color: 'red' }));

        expect(refusal.code).toBe('bad-arguments');
        expect(refusal.message).toBe('note_write takes no color');
        expect(refusal.lines).toEqual(['fields\ttext\ttail']);
    });

    test('a field the tool does not have is refused with a null value too', async () => {
        expect((await refusalOf(() => parseToolInput(write, { text: 'Hi', typo: null }))).message).toBe('note_write takes no typo');
    });

    test("a refusal keeps the schema's own sentence, and names the field where zod's does not", async () => {
        const byId = { name: 'node_get', input: z.object({ id: z.string() }) };
        expect((await refusalOf(() => parseToolInput(write, {}))).message).toBe('note_write needs text');
        expect((await refusalOf(() => parseToolInput(write, { text: 'Hi', tail: 1.5 }))).message).toStartWith('tail: ');
        expect((await refusalOf(() => parseToolInput(byId, { id: 1 }))).message).toStartWith('id: Invalid input');
    });

    test('input that is no object is refused', async () => {
        expect((await refusalOf(() => parseToolInput(write, ['Hi']))).message).toBe('note_write takes an object of fields');
    });
});

describe('ToolRefusal', () => {
    test('a refusal is a coded error, so a host that catches those catches it too', () => {
        expect(new ToolRefusal('code', 'message')).toBeInstanceOf(CodedError);
    });
});
