import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatOutputSchema, ChatTurnItem } from '@adecore/agent-contracts';
import { createChatCompletionsBackend } from '../chat/chat-completions-backend.ts';
import { chatWatch, info } from '../chat/chat-session.fixture.test.ts';
import { ChatSession } from '../chat/chat-session.ts';
import { createApiChatProvider } from './api-chat-provider.ts';
import { ModelCatalog } from './catalog.ts';

const COUNT: ChatOutputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false };

const catalog = new ModelCatalog({
    defaultModel: 'yes',
    profiles: { plain: { options: [], contextWindowTokens: {} } },
    models: [
        { slug: 'yes', name: 'Yes', profile: 'plain', structuredOutput: true },
        { slug: 'no', name: 'No', profile: 'plain', structuredOutput: false },
        { slug: 'unsaid', name: 'Unsaid', profile: 'plain' }
    ]
});

const folders: string[] = [];
const sessions: ChatSession[] = [];

afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.dispose()));
    await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

/* A whole chat on a plain API that gives every request this answer. */
async function chat(model: string, answer: () => Response) {
    const directory = await mkdtemp(join(tmpdir(), 'api-chat-provider-'));
    folders.push(directory);
    let requests = 0;

    const provider = createApiChatProvider({
        kind: 'nanogpt',
        name: 'Api',
        version: 'API key',
        service: { catalog, status: () => ({ configured: true, models: 3 }), onChange: () => () => undefined },
        createBackend: createChatCompletionsBackend({
            name: 'Api',
            url: 'https://api.example.test/v1',
            request: async () => {
                requests += 1;

                return answer();
            },
            apiKey: () => 'api-key',
            directory: () => directory,
            catalog,
            supportsTools: () => true,
            toolRounds: () => ({ roundsPerRun: 5, runs: 1 }),
            httpError: (status) => new Error(`Api request failed (HTTP ${status}).`),
            words: { noKey: 'No key.', unknownModel: 'Unknown model.', disconnected: 'Disconnected.', failed: 'Failed.', approval: 'May it?' }
        })
    });

    const watch = chatWatch();

    const session = new ChatSession({
        info: info({ provider: provider.kind, cwd: directory, selection: { model, options: {} } }),
        items: [],
        env: () => ({}),
        emit: watch.look,
        persist: () => undefined,
        persistSoon: () => undefined,
        provider
    });

    sessions.push(session);

    return {
        session,
        get requests() {
            return requests;
        },
        turn: async (): Promise<ChatTurnItem> => {
            await watch.until(() => session.info.activeTurnId === null);

            return session.thread.list().findLast((item): item is ChatTurnItem => item.kind === 'turn')!;
        }
    };
}

function text(content: string): Response {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

describe('a schema on a plain API', () => {
    test('a model the host marked answers in it, and the host checks the answer itself', async () => {
        const valid = await chat('yes', () => text('{"count":2}'));
        valid.session.send('count', { outputSchema: COUNT });
        expect(await valid.turn()).toMatchObject({ state: 'done', structuredOutput: { state: 'valid', value: { count: 2 } } });

        const ignored = await chat('yes', () => text('{"count":"two"}'));
        ignored.session.send('count', { outputSchema: COUNT });
        expect(await ignored.turn()).toMatchObject({ state: 'done', structuredOutput: { state: 'invalid', value: { count: 'two' } } });
    });

    test('a model that cannot, one the host said nothing of and one it does not know are refused before any request', async () => {
        for (const model of ['no', 'unsaid', 'gone']) {
            const run = await chat(model, () => text('{"count":2}'));

            expect(() => run.session.send('count', { outputSchema: COUNT })).toThrow(expect.objectContaining({ code: 'output-schema-unsupported' }));
            expect(run.session.thread.list()).toEqual([]);
            expect(run.requests).toBe(0);
        }
    });

    test('a schema the API turns down ends the turn with its own code', async () => {
        const run = await chat('yes', () => Response.json({ error: { code: 'invalid_json_schema' } }, { status: 400 }));
        run.session.send('count', { outputSchema: COUNT });

        const turn = await run.turn();
        expect(turn).toMatchObject({ state: 'error', errorCode: 'output-schema-refused' });
        expect(turn).not.toHaveProperty('structuredOutput');
        expect(run.requests).toBe(1);
    });
});
