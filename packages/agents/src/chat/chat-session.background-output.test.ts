import { describe, expect, test } from 'bun:test';
import { flush, rig } from './chat-session.fixture.test.ts';

function noRow() {
    return Promise.resolve(null);
}

async function startedCommand(outputInRow = false) {
    const run = rig();
    run.session.send('run it');
    await flush();
    run.event({ type: 'tool.started', ref: 'bash', name: 'Bash', input: { command: 'make watch', run_in_background: true }, parentRef: null });
    run.event({ type: 'background.started', taskId: 'b-1', ref: 'bash', monitor: false, description: null, outputInRow });

    return run;
}

describe('the output of a background command', () => {
    test('a task the chat never ran is task-not-found', async () => {
        const run = await startedCommand();

        await expect(run.session.backgroundOutput('b-2', noRow)).rejects.toMatchObject({ code: 'task-not-found' });
        await run.session.dispose();
    });

    test('a CLI that keeps none is chat-unsupported', async () => {
        const run = await startedCommand();

        await expect(run.session.backgroundOutput('b-1', noRow)).rejects.toMatchObject({ code: 'chat-unsupported' });
        await run.session.dispose();
    });

    test('a CLI that keeps it answers, also once the command ended', async () => {
        const run = await startedCommand();
        run.backend.backgroundOutput = (taskId) => Promise.resolve({ output: `${taskId} says hi`, size: 10, truncated: false });

        expect(await run.session.backgroundOutput('b-1', noRow)).toEqual({ output: 'b-1 says hi', size: 10, truncated: false, ended: false });

        run.event({ type: 'background.ended', taskId: 'b-1' });

        expect(await run.session.backgroundOutput('b-1', noRow)).toMatchObject({ ended: true });
        await run.session.dispose();
    });

    test('once the process is gone the output went with it', async () => {
        const run = await startedCommand();
        run.backend.backgroundOutput = () => Promise.resolve({ output: '', size: 0, truncated: false });
        run.event({ type: 'background.ended', taskId: 'b-1' });
        run.event({ type: 'exit', exitCode: 0 });

        await expect(run.session.backgroundOutput('b-1', noRow)).rejects.toThrow("went with the chat's process");
        await run.session.dispose();
    });

    test('a command that writes into its row reads the end of that row, without the CLI', async () => {
        const run = await startedCommand(true);
        const rows: string[] = [];
        run.event({ type: 'background.ended', taskId: 'b-1' });
        run.event({ type: 'exit', exitCode: 0 });

        const answer = await run.session.backgroundOutput('b-1', (itemId) => {
            rows.push(itemId);

            return Promise.resolve(`${'x'.repeat(9_000)}done`);
        });

        expect(rows).toHaveLength(1);
        expect(answer).toMatchObject({ size: 9_004, truncated: true, ended: true });
        expect(answer.output.endsWith('done')).toBe(true);
        await run.session.dispose();
    });
});
