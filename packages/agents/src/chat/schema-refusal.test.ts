import { describe, expect, jest, test } from 'bun:test';
import { refusesSchema } from './schema-refusal.ts';

function refused(body: unknown, status = 400): Promise<boolean> {
    return refusesSchema(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }), new AbortController().signal);
}

describe('refusesSchema', () => {
    test('knows the ways an API says it does not take the schema', async () => {
        expect(await refused({ error: { message: 'Bad schema', code: 'invalid_json_schema' } })).toBe(true);
        expect(await refused({ error: { message: 'Unsupported parameter', param: 'response_format', code: null } })).toBe(true);
        expect(await refused({ error: { message: 'Bad schema', param: 'response_format.json_schema.schema' } }, 422)).toBe(true);
        expect(await refused({ error: { message: 'This response_format type is unavailable now', code: 'invalid_request_error', param: null } })).toBe(true);
        expect(await refused({ object: 'error', message: 'json_schema is not supported', code: 400 })).toBe(true);
    });

    test('is not misled by another error, another status or a body it cannot read', async () => {
        expect(await refused({ error: { message: 'Too many tokens', param: 'messages', code: 'context_length_exceeded' } })).toBe(false);
        expect(await refused({ error: { code: 'invalid_json_schema' } }, 401)).toBe(false);
        expect(await refused({ error: { code: 'invalid_json_schema' } }, 500)).toBe(false);
        expect(await refused('<html>response_format</html>')).toBe(false);
        expect(await refused('null')).toBe(false);
        expect(await refused('')).toBe(false);
        expect(await refusesSchema(new Response(null, { status: 400 }), new AbortController().signal)).toBe(false);
    });

    test('takes the cause an API names over what its message quotes', async () => {
        const message = 'The text "response_format: json_schema" is too long';

        expect(await refused({ error: { message, param: 'messages', code: 'context_length_exceeded' } })).toBe(false);
        expect(await refused({ error: { message, param: 'messages', code: null } })).toBe(false);
        expect(await refused({ error: { message, param: null, code: 'context_length_exceeded' } })).toBe(false);
        expect(await refused({ detail: [{ loc: ['body', 'messages'], msg: message }] }, 422)).toBe(false);
        expect(await refused({ error: { message: 'Bad schema', param: 'text.format.schema', code: 'invalid_json_schema' } })).toBe(true);
    });

    test('reads the message where the code only says that the request was wrong', async () => {
        const codes = [400, '400', '', null, 'bad_request', 'BadRequest', 'BAD_REQUEST', 'invalid_request', 'invalid_request_error', 'invalid_value'];

        for (const code of codes) {
            expect([code, await refused({ error: { message: 'response_format json_schema is not supported', param: null, code } })]).toEqual([code, true]);
            expect([code, await refused({ error: { message: 'Too many tokens', param: null, code } })]).toEqual([code, false]);
        }
    });

    test('reads an error that is a text, beside a message or not, and the place a validation error names', async () => {
        expect(await refused({ error: 'json_schema is not supported' })).toBe(true);
        expect(await refused({ error: 'Bad Request', message: 'response_format is not supported', code: 400 })).toBe(true);
        expect(await refused({ error: 'Too many tokens' })).toBe(false);
        expect(await refused({ detail: [{ loc: ['body', 'model'] }, { loc: ['body', 'response_format', 'type'], msg: 'Bad value' }] }, 422)).toBe(true);
        expect(await refused({ detail: 'Not found' })).toBe(false);
    });

    test('lets go of a body that stays open, after a few seconds or at a stop', async () => {
        jest.useFakeTimers();

        try {
            for (const giveUp of [() => jest.advanceTimersByTime(5_000), (stop: AbortController) => stop.abort()]) {
                const reading = Promise.withResolvers<void>();
                let cancelled = false;
                const stop = new AbortController();

                const body = new ReadableStream<Uint8Array>(
                    {
                        pull: () => reading.resolve(),
                        cancel: () => {
                            cancelled = true;
                        }
                    },
                    { highWaterMark: 0 }
                );

                const answer = refusesSchema(new Response(body, { status: 400 }), stop.signal);
                await reading.promise;
                giveUp(stop);
                expect(await answer).toBe(false);
                expect(cancelled).toBe(true);
            }
        } finally {
            jest.useRealTimers();
        }
    });

    test('gives up on a long body and lets go of it', async () => {
        let cancelled = false;

        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => controller.enqueue(new Uint8Array(16 * 1024).fill(32)),
            cancel: () => {
                cancelled = true;
            }
        });

        expect(await refusesSchema(new Response(body, { status: 400 }), new AbortController().signal)).toBe(false);
        expect(cancelled).toBe(true);
    });

    test('a body that breaks off is no refusal and no error', async () => {
        const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error('reset with api-key')) });

        expect(await refusesSchema(new Response(body, { status: 400 }), new AbortController().signal)).toBe(false);
    });
});
