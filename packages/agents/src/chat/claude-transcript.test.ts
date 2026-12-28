import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectSlug, findClaudeSession, findSubagentsDir, TranscriptProjection } from './claude-transcript.ts';

const SESSION = '0b6f3c1e-4a2d-4f7e-9c8b-1d2e3f4a5b6c';

let projects: string;

async function transcriptIn(cwd: string, sessionId = SESSION): Promise<string> {
    const dir = join(projects, claudeProjectSlug(cwd));
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${sessionId}.jsonl`);
    await writeFile(path, '{"type":"user"}\n');

    return path;
}

beforeEach(async () => {
    projects = await mkdtemp(join(tmpdir(), 'adecore-claude-sessions-'));
});

afterEach(async () => {
    await rm(projects, { recursive: true, force: true });
});

describe('findClaudeSession', () => {
    test("takes the transcript in the folder of the chat's own directory over one elsewhere", async () => {
        await transcriptIn('/work/other');
        const own = await transcriptIn('/work/demo');
        expect(await findClaudeSession(projects, SESSION, '/work/demo')).toBe(own);
    });

    test('finds a session in another project folder by its id alone', async () => {
        const elsewhere = await transcriptIn('/work/other');
        expect(await findClaudeSession(projects, SESSION, '/work/demo')).toBe(elsewhere);
        expect(await findClaudeSession(projects, SESSION)).toBe(elsewhere);
    });

    test('searches again once the file it found before was deleted', async () => {
        const first = await transcriptIn('/work/first');
        expect(await findClaudeSession(projects, SESSION)).toBe(first);
        await rm(first);
        expect(await findClaudeSession(projects, SESSION)).toBeNull();
        const second = await transcriptIn('/work/second');
        expect(await findClaudeSession(projects, SESSION)).toBe(second);
    });

    test('answers null for a session nobody kept, a missing projects folder and an id that reaches outside', async () => {
        await transcriptIn('/work/demo');
        expect(await findClaudeSession(projects, 'missing')).toBeNull();
        expect(await findClaudeSession(join(projects, 'nope'), SESSION)).toBeNull();
        expect(await findClaudeSession('', SESSION)).toBeNull();
        expect(await findClaudeSession(projects, `../${SESSION}`)).toBeNull();
        expect(await findClaudeSession(projects, `a\\${SESSION}`)).toBeNull();
    });
});

describe('findSubagentsDir', () => {
    test('is the folder beside the transcript, once the CLI made it', async () => {
        const transcript = await transcriptIn('/work/other');
        expect(await findSubagentsDir(projects, '/work/demo', SESSION)).toBeNull();
        const dir = join(transcript, '..', SESSION, 'subagents');
        await mkdir(dir, { recursive: true });
        expect(await findSubagentsDir(projects, '/work/demo', SESSION)).toBe(dir);
    });
});

describe('TranscriptProjection', () => {
    test('shows what was said to the agent, and no notice or message Claude Code wrote on a user line', async () => {
        const path = join(projects, 'agent-a.jsonl');
        const user = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'user', uuid: text, message: { role: 'user', content: text }, ...extra });

        const lines = [
            user('Find why the login test is flaky'),
            user('<task-notification>\n<task-id>b1</task-id>\n</task-notification>', { origin: { kind: 'task-notification' }, promptSource: 'system' }),
            user('<agent-message from="a7997689">The retry waits 50 ms</agent-message>'),
            user('Summary of the earlier work', { isCompactSummary: true }),
            user('Check the retry logic too')
        ];

        await writeFile(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
        const projection = new TranscriptProjection(path);
        await projection.refresh();

        expect(projection.items().flatMap((item) => (item.kind === 'user' ? [item.text] : []))).toEqual([
            'Find why the login test is flaky',
            'Check the retry logic too'
        ]);
    });

    test('shows what the agent that opened it sent it later, without the words Claude Code puts around it', async () => {
        const path = join(projects, 'agent-b.jsonl');
        const coordinator = { origin: { kind: 'coordinator' }, isMeta: true };
        const queued = (uuid: string, prompt: string, extra: Record<string, unknown>) => ({
            type: 'attachment',
            uuid,
            attachment: { type: 'queued_command', prompt, ...extra }
        });

        const lines = [
            { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Fix the login test' } },
            queued('a1', 'Leave the retry alone', coordinator),
            queued('a2', '<task-notification>\n<task-id>b1</task-id>\n</task-notification>', { origin: { kind: 'task-notification' } }),
            queued('a3', 'What the person asked before', { origin: { kind: 'unclassified' }, isMeta: true }),
            {
                type: 'user',
                uuid: 'u2',
                ...coordinator,
                message: {
                    role: 'user',
                    content:
                        'The coordinator sent a message while you were working:\nUse the new clock.\n\nIt is in clock.ts.\n\nAddress this before completing your current task.'
                }
            }
        ];

        await writeFile(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
        const projection = new TranscriptProjection(path);
        await projection.refresh();

        expect(projection.items().map((item) => (item.kind === 'user' ? item.text : item.kind))).toEqual([
            'Fix the login test',
            'Leave the retry alone',
            'Use the new clock.\n\nIt is in clock.ts.'
        ]);
    });
});
