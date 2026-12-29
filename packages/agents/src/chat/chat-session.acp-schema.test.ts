import { expect, test } from 'bun:test';
import type { ChatOutputSchema, ChatTurnItem } from '@adecore/agent-contracts';
import { createCopilotProvider, createGrokProvider } from '../providers/acp-vendors.ts';
import type { ChatProvider } from '../providers/provider.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { chatWatch, info } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';

const COUNT: ChatOutputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] };

function acpChat(provider: ChatProvider, options: FakeAcpOptions, env: Record<string, string> = {}) {
    const cli = inProcess(fakeAcpWith(options));
    const watch = chatWatch();

    const session = new ChatSession({
        info: info({ provider: provider.kind, selection: provider.catalog.normalize(undefined) }),
        items: [],
        env: () => env,
        emit: watch.look,
        persist: () => undefined,
        persistSoon: () => undefined,
        provider,
        spawn: cli.spawn
    });

    const ask = async (text: string, outputSchema?: ChatOutputSchema): Promise<ChatTurnItem> => {
        session.send(text, outputSchema === undefined ? {} : { outputSchema });
        await watch.until(() => session.info.activeTurnId === null);

        return session.thread
            .list()
            .filter((item): item is ChatTurnItem => item.kind === 'turn')
            .at(-1)!;
    };

    return { session, cli, ask };
}

test('an ACP agent is asked at its start whether it takes a schema, and the host checks its answer', async () => {
    const provider = createGrokProvider({});
    expect(provider.capabilities.structuredOutput).toBeUndefined();
    expect(provider.structuredOutputKnown?.()).toBe(false);
    const { session, cli, ask } = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45' });

    expect((await ask('answer: {"count":7}', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect((await ask('answer: {"count":"seven"}', COUNT)).structuredOutput).toMatchObject({ state: 'invalid', value: { count: 'seven' } });
    expect((await ask('no answer: no JSON', COUNT)).structuredOutput).toEqual({ state: 'invalid', errors: ['no JSON'] });
    expect((await ask('hello', COUNT)).structuredOutput).toEqual({ state: 'missing' });
    expect((await ask('hello')).structuredOutput).toBeUndefined();
    expect(await ask('invalid params: outputSchema must be a JSON object', COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-refused' });

    expect(provider.capabilities.structuredOutput).toBe('turn');
    expect(provider.structuredOutputKnown?.()).toBe(true);
    expect(cli.started).toHaveLength(1);
    await session.dispose();
});

test('what an agent says of a wrong answer is kept short on the turn, however long it is', async () => {
    const { session, ask } = acpChat(createGrokProvider({}), { outputSchemas: 'grok', metaVersion: '1.0.45' });
    const { structuredOutput } = await ask(`no answer: ${'x'.repeat(100_000)}`, COUNT);

    expect(structuredOutput).toEqual({ state: 'invalid', errors: ['x'.repeat(500)] });
    await session.dispose();
});

test('what Grok says of a schema it cannot use is kept short in the chat, however long it is', async () => {
    const { session, ask } = acpChat(createGrokProvider({}), { outputSchemas: 'grok', metaVersion: '1.0.45' });
    const said = `invalid output schema: ${'x'.repeat(100_000)}`;

    expect(await ask(`no answer: ${said}`, COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-refused' });
    const notes = session.thread.list().flatMap((item) => (item.kind === 'note' ? [item.text] : []));
    expect(notes).toEqual([said.slice(0, 500)]);
    await session.dispose();
});

test('what Grok says of a schema it cannot use never ends in half a character', async () => {
    const { session, ask } = acpChat(createGrokProvider({}), { outputSchemas: 'grok', metaVersion: '1.0.45' });
    const whole = 'invalid output schema: '.padEnd(499, 'x');

    await ask(`no answer: ${whole}\u{1f600} and more`, COUNT);
    const notes = session.thread.list().flatMap((item) => (item.kind === 'note' ? [item.text] : []));
    expect(notes).toEqual([whole]);
    await session.dispose();
});

test('an ACP agent that takes none is refused before its prompt goes out', async () => {
    const cases: Array<[ChatProvider, FakeAcpOptions]> = [
        [createGrokProvider({}), { metaVersion: '1.0.44' }],
        [createCopilotProvider({}), {}]
    ];

    for (const [provider, options] of cases) {
        const { session, ask } = acpChat(provider, options);

        expect(await ask('history?', COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        expect(await ask('history?', COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        await ask('history?');
        const said = session.thread.list().flatMap((item) => (item.kind === 'assistant' ? [item.text] : []));
        expect(said.at(-1)).toBe('prompts before: 0');
        await session.dispose();
    }
});

test('an agent updated since it took no schema gets one, with nothing but such messages to start it', async () => {
    const provider = createGrokProvider({});
    const old = acpChat(provider, { metaVersion: '1.0.44' });
    expect(await old.ask('answer: {"count":7}', COUNT)).toMatchObject({ errorCode: 'output-schema-unsupported' });
    expect(provider.structuredOutputKnown?.()).toBe(false);

    const updated = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45' });
    expect((await updated.ask('answer: {"count":7}', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    await Promise.all([old.session.dispose(), updated.session.dispose()]);
});

test('a chat whose process is older than what the provider last heard is refused as one that takes no schema', async () => {
    const provider = createGrokProvider({});
    const old = acpChat(provider, { metaVersion: '1.0.44' });
    await old.ask('hello');
    const updated = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45' });
    await updated.ask('hello');
    expect(provider.capabilities.structuredOutput).toBe('turn');

    old.session.deliverNote({ noteId: 'told', note: 'told', preamble: 'Heard before the prompt.' });
    expect(await old.ask('answer: {"count":7}', COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
    // It never went out, so the next prompt still has to say it.
    expect(old.session.preambles).toEqual(['Heard before the prompt.']);
    await old.ask('history?');
    expect(
        old.session.thread
            .list()
            .flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))
            .at(-1)
    ).toBe('prompts before: 1');
    await Promise.all([old.session.dispose(), updated.session.dispose()]);
});

test('a chat whose process takes a schema keeps it after a process of another chat said that it takes none', async () => {
    const provider = createGrokProvider({});
    const first = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45' });
    await first.ask('hello');
    const older = acpChat(provider, { metaVersion: '1.0.44' });
    await older.ask('hello');
    expect(provider.capabilities.structuredOutput).toBeUndefined();

    expect((await first.ask('answer: {"count":7}', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect(first.cli.started).toHaveLength(1);
    expect(await older.ask('answer: {"count":7}', COUNT)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
    await Promise.all([first.session.dispose(), older.session.dispose()]);
});

test('what Grok takes is known for both of its logins once a chat on either started', async () => {
    const provider = createGrokProvider({});
    let changes = 0;
    provider.onChange?.(() => {
        changes += 1;
    });

    const withKey = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45', authMethod: 'xai.api_key' }, { XAI_API_KEY: 'placeholder' });
    expect((await withKey.ask('answer: {"count":7}', COUNT)).structuredOutput).toMatchObject({ state: 'valid' });
    expect([provider.structuredOutputKnown?.(), provider.capabilities.structuredOutput]).toEqual([true, 'turn']);
    expect(changes).toBeGreaterThan(0);

    const older = acpChat(provider, { metaVersion: '1.0.44', authMethod: 'cached_token' });
    await older.ask('hello');
    expect([provider.structuredOutputKnown?.(), provider.capabilities.structuredOutput]).toEqual([false, undefined]);

    const again = acpChat(provider, { outputSchemas: 'grok', metaVersion: '1.0.45', authMethod: 'xai.api_key' }, { XAI_API_KEY: 'placeholder' });
    await again.ask('hello');
    expect([provider.structuredOutputKnown?.(), provider.capabilities.structuredOutput]).toEqual([true, 'turn']);
    await Promise.all([withKey, older, again].map((chat) => chat.session.dispose()));
});
