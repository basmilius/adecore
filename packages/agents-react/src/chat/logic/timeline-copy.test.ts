import { describe, expect, test } from 'bun:test';
import type { ChatAssistantItem, ChatToolItem, ChatUserItem } from '@adecore/agent-contracts';
import type { TimelineRow } from '../../host/timeline-row';
import { turnCounts } from './timeline';
import { markdownOf, messageTextOf, stripMarkdown } from './timeline-copy';

const user: ChatUserItem = { id: 'u1', kind: 'user', createdAt: 0, turnId: null, text: 'Fix the build' };

const assistant: ChatAssistantItem = { id: 'a1', kind: 'assistant', createdAt: 0, turnId: null, text: '## Done\n\nI fixed **the build**.', streaming: false };

function tool(patch: Partial<ChatToolItem>): ChatToolItem {
    return {
        id: 't1',
        kind: 'tool',
        createdAt: 0,
        turnId: null,
        toolUseId: 'call-1',
        name: 'Bash',
        input: {},
        output: 'ok',
        state: 'done',
        parentToolUseId: null,
        ...patch
    };
}

describe('stripMarkdown', () => {
    test('drops the marks and keeps what they marked', () => {
        expect(stripMarkdown('# Title\n\nA **bold** and *thin* word, `code` too.')).toBe('Title\n\nA bold and thin word, code too.');
        expect(stripMarkdown('See [the docs](https://bas.dev/docs).')).toBe('See the docs.');
        expect(stripMarkdown('> quoted\n> lines')).toBe('quoted\nlines');
        expect(stripMarkdown('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
    });

    test('leaves an underscore alone, because identifiers are full of them', () => {
        expect(stripMarkdown('the field is `file_path` and the_other_one')).toBe('the field is file_path and the_other_one');
    });

    test('takes out double underscores around words, and keeps the ones inside a name', () => {
        expect(stripMarkdown('This is __bold__, **so is __this__** and (__that__).')).toBe('This is bold, so is this and (that).');
        expect(stripMarkdown('I call mcp__docs__search now.')).toBe('I call mcp__docs__search now.');
        expect(stripMarkdown('foo__bar in one\n\nand baz__qux')).toBe('foo__bar in one\n\nand baz__qux');
    });

    test('keeps code as it was written', () => {
        expect(stripMarkdown('Run `rm -rf dist/*.js build/*.js` in `__init__.py`.')).toBe('Run rm -rf dist/*.js build/*.js in __init__.py.');
        expect(stripMarkdown('```bash\n# clean\nrm -rf dist/*.js build/*.js\n```')).toBe('# clean\nrm -rf dist/*.js build/*.js');
        expect(stripMarkdown('~~~md\n> **kept** [a](b)\n~~~')).toBe('> **kept** [a](b)');
        expect(stripMarkdown('Before:\n\n    # indented\n    a = b * c * d')).toBe('Before:\n\n# indented\na = b * c * d');
        expect(stripMarkdown('A ``tick ` inside`` and [`a[0]`](x.ts).')).toBe('A tick ` inside and a[0].');
    });

    test('keeps the indentation inside code that stands in a list or a quote', () => {
        expect(stripMarkdown('- run\n\n  ```py\n  if a:\n      # b\n  ```')).toBe('- run\n\nif a:\n    # b');
        expect(stripMarkdown('> ```sh\n> # one\n> two\n> ```')).toBe('# one\ntwo');
    });
});

describe('messageTextOf', () => {
    test('a question is its own text and an answer is its markdown as text', () => {
        expect(messageTextOf({ kind: 'user', id: 'r1', item: user })).toBe('Fix the build');
        expect(messageTextOf({ kind: 'assistant', id: 'r2', item: assistant })).toBe('Done\n\nI fixed the build.');
    });

    test('a tool call answers with its output, or with what it has so far', () => {
        expect(messageTextOf({ kind: 'work', id: 'r3', tool: tool({}) })).toBe('ok');
        const running = tool({ output: null, state: 'running', progress: { startedAt: 0, description: null, output: 'half' } });
        expect(messageTextOf({ kind: 'work-live', id: 'r4', tool: running })).toBe('half');
    });

    test('a card hands over its outputs and what it went on over, in order', () => {
        const row: TimelineRow = {
            kind: 'work-card',
            id: 'r9',
            card: { takes: () => true, Card: () => null },
            items: [tool({ output: 'first' }), tool({ id: 't2', output: 'last' })],
            expanded: false,
            toggleId: 'r9',
            between: [
                {
                    after: tool({}).id,
                    rows: [
                        { kind: 'assistant', id: 'r2', item: assistant },
                        { kind: 'work-group', id: 'r3', tools: [tool({ output: 'listed' })], summary: '1 call', expanded: true, toggleId: 'r3' },
                        { kind: 'work', id: 'r4', tool: tool({ output: 'listed' }), nested: true }
                    ]
                }
            ]
        };

        expect(messageTextOf(row)).toBe('first\n\nDone\n\nI fixed the build.\n\nlisted\n\nlast');
    });

    test('a group of calls hands over every output it has', () => {
        const row: TimelineRow = {
            kind: 'work-group',
            id: 'r5',
            tools: [tool({}), tool({ id: 't2', output: null })],
            summary: '2 calls',
            expanded: false,
            toggleId: 'r5'
        };
        expect(messageTextOf(row)).toBe('ok');
    });

    test('copies colored tool output as plain text for settled, live and grouped calls', () => {
        const colored = '\x1b[32;1mPASS\x1b[0m\n';
        const settled = tool({ output: colored });
        const running = tool({ output: null, state: 'running', progress: { startedAt: 0, description: null, output: colored } });
        expect(messageTextOf({ kind: 'work', id: 'settled', tool: settled })).toBe('PASS\n');
        expect(messageTextOf({ kind: 'work-live', id: 'live', tool: running })).toBe('PASS\n');
        expect(messageTextOf({ kind: 'work-group', id: 'group', tools: [settled, running], summary: '2 calls', expanded: false, toggleId: 'group' })).toBe(
            'PASS\n\n\nPASS\n'
        );
    });

    test('a row that is a divider or a fold carries no message', () => {
        expect(messageTextOf({ kind: 'compaction', id: 'r6', preTokens: 10 })).toBeNull();
        expect(messageTextOf({ kind: 'working', id: 'r7', turnId: 't1', startedAt: 0, counts: turnCounts([]) })).toBeNull();
    });
});

describe('markdownOf', () => {
    test('only an answer has a source to copy', () => {
        expect(markdownOf({ kind: 'assistant', id: 'r2', item: assistant })).toBe('## Done\n\nI fixed **the build**.');
        expect(markdownOf({ kind: 'user', id: 'r1', item: user })).toBeNull();
    });
});
