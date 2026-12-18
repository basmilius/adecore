import { describe, expect, test } from 'bun:test';
import { flush, rig } from './chat-session.fixture.test.ts';

describe('a model the CLI moved the session to', () => {
    test('becomes the pick of a chat still on the model it replaced, with its options kept', async () => {
        const run = rig();
        run.session.configure({ selection: { model: 'claude-opus-5-5', options: { effort: 'medium' } } });
        run.session.send('hello');
        await flush();
        run.event({ type: 'model', model: 'claude-opus-5', replaces: 'claude-opus-5-5' });

        expect(run.session.info.model).toBe('claude-opus-5');
        expect(run.session.info.selection).toMatchObject({ model: 'claude-opus-5', options: { effort: 'medium' } });

        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.send('again');
        await flush();

        expect(run.launched()?.selection.model).toBe('claude-opus-5');
        await run.session.dispose();
    });

    test('leaves a pick made since, and a model the catalog does not know, as they are', async () => {
        const run = rig();
        run.session.configure({ selection: { model: 'claude-sonnet-5', options: {} } });
        run.session.send('hello');
        await flush();
        run.event({ type: 'model', model: 'claude-opus-5', replaces: 'claude-opus-5-5' });
        run.event({ type: 'model', model: 'claude-unknown-1', replaces: 'claude-sonnet-5' });

        expect(run.session.info.model).toBe('claude-unknown-1');
        expect(run.session.info.selection.model).toBe('claude-sonnet-5');
        await run.session.dispose();
    });
});
