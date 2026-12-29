import { describe, expect, test } from 'bun:test';
import type { ChatOutputSchema } from '@adecore/agent-contracts';
import { run, SPEC, turn, type Frame } from '../testing/acp-backend.fixture.test.ts';
import { fakeAcpV2With } from '../testing/fake-acp-v2.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import type { AcpAgentSpec } from './acp-backend.ts';
import { COPILOT_SESSION_EVENT } from './acp-protocol.ts';
import { GROK_SCHEMAS } from './acp-structured-output.ts';

const COUNT: ChatOutputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] };

/* Every turn in order, each to its end, with what the backend said of it and the prompts the agent got. */
async function turns(texts: ReadonlyArray<{ text: string; schema?: ChatOutputSchema }>, fake: ReturnType<typeof run>) {
    await fake.backend.start();
    const ends = [];

    for (const { text, schema } of texts) {
        fake.backend.sendTurn({ ...turn(text), ...(schema === undefined ? {} : { outputSchema: schema }) });
        ends.push(await fake.next('turn.done', (event) => event.promptId === `prompt-${text}`));
    }

    await fake.backend.dispose();

    return { ends, prompts: prompts(fake.sent) };
}

function prompts(sent: readonly Frame[]): Array<Record<string, unknown>> {
    return sent.flatMap((frame) => (frame.method === 'session/prompt' && frame.params ? [frame.params] : []));
}

const versions: Array<[string, () => ReturnType<typeof run>]> = [
    ['1', () => run({ outputSchemas: 'announced' })],
    ['2', () => run({}, {}, SPEC, fakeAcpV2With({ outputSchemas: true }))]
];

describe.each(versions)('an agent of version %s that announces `responseFormat`', (_version, start) => {
    test('gets the schema with the turn that asks for one, and its `output` is the answer', async () => {
        const { ends, prompts: sent } = await turns([{ text: 'answer: {"count":7}', schema: COUNT }, { text: 'hello' }], start());

        expect(sent.map((params) => params.responseFormat)).toEqual([{ type: 'jsonSchema', schema: COUNT }, undefined]);
        expect(ends).toMatchObject([{ state: 'done', answer: { value: { count: 7 } } }, { state: 'done' }]);
        expect(ends[1]).not.toHaveProperty('answer');
    });

    test('a turn that ends without an `output` has no answer', async () => {
        const { ends } = await turns([{ text: 'hello', schema: COUNT }], start());

        expect(ends[0]).toMatchObject({ state: 'done' });
        expect(ends[0]).not.toHaveProperty('answer');
    });

    test('a stopped turn ends as stopped', async () => {
        const fake = start();
        await fake.backend.start();
        fake.backend.sendTurn({ ...turn('slow'), outputSchema: COUNT });
        fake.backend.interrupt();

        expect(await fake.next('turn.done')).toMatchObject({ state: 'aborted' });
        await fake.backend.dispose();
    });
});

test.each([
    ['version 1', () => run({ outputSchemas: 'announced' })],
    ['version 2', () => run({}, {}, SPEC, fakeAcpV2With({ outputSchemas: true }))],
    ['Grok', () => grok()]
])('an answer of `null` is none: %s', async (_agent, start) => {
    const { ends } = await turns([{ text: 'answer: null', schema: COUNT }], start());

    expect(ends[0]).toMatchObject({ state: 'done' });
    expect(ends[0]).not.toHaveProperty('answer');
});

test('invalid params refuse the schema only when they are about it and the prompt had one', async () => {
    const { ends } = await turns(
        [
            { text: 'invalid params: responseFormat: unsupported keyword "not"', schema: COUNT },
            { text: 'invalid params: unknown content block', schema: COUNT },
            { text: 'invalid params: schema of a tool' }
        ],
        run({ outputSchemas: 'announced' })
    );

    expect(ends.map((end) => [end.state, end.schemaRefused])).toEqual([
        ['error', true],
        ['error', undefined],
        ['error', undefined]
    ]);
});

test('a turn of version 2 that fails over its schema after the prompt was taken refuses it too', async () => {
    const fails = (error: object): string => `fail: ${JSON.stringify(error)}`;

    const { ends } = await turns(
        [
            { text: fails({ code: -32602, message: 'Invalid params: schema' }), schema: COUNT },
            { text: fails({ code: -32603, message: 'No answer fit the schema' }), schema: COUNT }
        ],
        run({}, {}, SPEC, fakeAcpV2With({ outputSchemas: true }))
    );

    expect(ends.map((end) => [end.state, end.schemaRefused])).toEqual([
        ['error', true],
        ['error', undefined]
    ]);
});

const GROK: AcpAgentSpec = { ...SPEC, kind: 'grok', outputSchemas: GROK_SCHEMAS };
const grok = (options: FakeAcpOptions = {}) => run({ outputSchemas: 'grok', metaVersion: '1.0.45', ...options }, {}, GROK);

describe('Grok', () => {
    test('gets the schema in `_meta`, and its answer or its reason for none comes from there', async () => {
        const { ends, prompts: sent } = await turns(
            [
                { text: 'answer: {"count":7}', schema: COUNT },
                { text: 'no answer: "count" is a required property', schema: COUNT },
                { text: 'no answer: invalid output schema: unknown type', schema: COUNT },
                { text: 'hello', schema: COUNT },
                { text: 'answer: {"count":8}' }
            ],
            grok()
        );

        expect(sent.map((params) => params._meta)).toEqual([...Array.from({ length: 4 }, () => ({ outputSchema: COUNT })), undefined]);
        expect(sent.every((params) => !('responseFormat' in params))).toBe(true);
        expect(ends.map(({ state, answer, schemaRefused }) => ({ state, answer, schemaRefused }))).toEqual([
            { state: 'done', answer: { value: { count: 7 } }, schemaRefused: undefined },
            { state: 'done', answer: { errors: ['"count" is a required property'] }, schemaRefused: undefined },
            { state: 'error', answer: undefined, schemaRefused: true },
            { state: 'done', answer: undefined, schemaRefused: undefined },
            { state: 'done', answer: undefined, schemaRefused: undefined }
        ]);
    });

    test('uses the field of the protocol once it announces that one', async () => {
        const { ends, prompts: sent } = await turns([{ text: 'answer: {"count":7}', schema: COUNT }], grok({ outputSchemas: 'announced' }));

        expect(sent[0]).toMatchObject({ responseFormat: { type: 'jsonSchema' } });
        expect(sent[0]).not.toHaveProperty('_meta');
        expect(ends[0]).toMatchObject({ answer: { value: { count: 7 } } });
    });
});

test('an agent that takes no schema says so in its handshake, and a turn with one never reaches it', async () => {
    const cases: Array<[FakeAcpOptions, AcpAgentSpec, boolean]> = [
        [{ outputSchemas: 'announced' }, SPEC, true],
        [{}, SPEC, false],
        [{ metaVersion: '1.0.45' }, GROK, true],
        [{ version: '1.2.0' }, GROK, true],
        [{ metaVersion: '1.0.44' }, GROK, false],
        [{ metaVersion: '' }, GROK, false],
        [{ version: '' }, GROK, false],
        [{ version: '1.0' }, GROK, false],
        [{ version: 'dev' }, GROK, false],
        [{ metaVersion: '1.0.45-alpha.1' }, GROK, false],
        [{ metaVersion: '1.0.46-alpha.1' }, GROK, true],
        [{ metaVersion: 'nightly 2026.12.29' }, GROK, false],
        [{ version: '', metaVersion: '1.0.45' }, GROK, true]
    ];

    for (const [options, spec, takes] of cases) {
        const told: boolean[] = [];
        const fake = run(options, {}, { ...spec, onOutputSchemas: (value) => told.push(value) });
        await fake.backend.start();
        expect([options, told]).toEqual([options, [takes]]);
        const send = () => fake.backend.sendTurn({ ...turn('hello'), outputSchema: COUNT });

        if (takes) {
            send();
            expect((await fake.next('turn.done')).state).toBe('done');
        } else {
            expect(send).toThrow(expect.objectContaining({ code: 'output-schema-unsupported' }));
        }

        expect(prompts(fake.sent)).toHaveLength(takes ? 1 : 0);
        await fake.backend.dispose();
    }
});

/* An agent whose answers to `session/prompt` the test sends itself. */
async function scripted(spec: AcpAgentSpec) {
    const agent = fakeAcpWith({ outputSchemas: 'announced' });
    let out: (frame: Record<string, unknown>) => void = () => undefined;

    const fake = run({}, {}, spec, (io) => {
        const program = agent(io);
        out = (frame) => io.out({ jsonrpc: '2.0', ...frame });

        return {
            onLine: (line) => {
                if ((JSON.parse(line) as Frame).method !== 'session/prompt') {
                    program.onLine(line);
                }
            }
        };
    });

    await fake.backend.start();
    const requests = () => fake.sent.filter((frame) => frame.method === 'session/prompt');

    return {
        ...fake,
        requests,
        say: (method: string, params: Record<string, unknown>) => out({ method, params }),
        answer: (index: number, result: Record<string, unknown>) => out({ id: requests()[index]?.id, result })
    };
}

test('a turn of Copilot with a schema waits past its idle for the response that has the answer', async () => {
    const fake = await scripted({ ...SPEC, kind: 'copilot' });
    fake.backend.sendTurn({ ...turn('count'), outputSchema: COUNT });
    const { sessionId } = fake.requests()[0]!.params!;
    fake.say(COPILOT_SESSION_EVENT, { sessionId, type: 'assistant.turn_start' });
    fake.say(COPILOT_SESSION_EVENT, { sessionId, type: 'assistant.idle' });
    fake.answer(0, { stopReason: 'end_turn', output: { count: 7 } });

    expect(await fake.next('turn.done')).toMatchObject({ state: 'done', answer: { value: { count: 7 } } });
    expect(fake.events.some((event) => event.type === 'background.started')).toBe(false);
    await fake.backend.dispose();
});

test('a message that steers a turn carries its schema, and the last response has the answer', async () => {
    const fake = await scripted({ ...SPEC, steer: 'prompt' });
    fake.backend.sendTurn({ ...turn('count'), outputSchema: COUNT });
    const steered = fake.backend.steerTurn!(turn('and these'));
    expect(prompts(fake.sent).map((params) => params.responseFormat)).toEqual(Array.from({ length: 2 }, () => ({ type: 'jsonSchema', schema: COUNT })));

    fake.answer(0, { stopReason: 'end_turn', output: { count: 1 } });
    expect(await steered).toBe(true);
    fake.answer(1, { stopReason: 'end_turn', output: { count: 7 } });

    expect(await fake.next('turn.done')).toMatchObject({ state: 'done', answer: { value: { count: 7 } } });
    expect(fake.events.filter((event) => event.type === 'turn.done')).toHaveLength(1);
    await fake.backend.dispose();
});
