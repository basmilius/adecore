import { expect, test } from 'bun:test';
import { mcpOutcomeOf } from './mcp-outcome.ts';

test('an answer failed only where its envelope says so', () => {
    expect(mcpOutcomeOf({ content: [], isError: true })).toBe('failed');
    expect(mcpOutcomeOf({ type: 'MCP', output: { ErrorOutput: 'No such site' } })).toBe('failed');
    expect(mcpOutcomeOf({ type: 'MCP', output: { PartialOutput: 'a' } })).toBe('unknown');
    expect(mcpOutcomeOf({ type: 'MCP', output: {} })).toBe('unknown');
});

test('an answer without an envelope that says otherwise went well', () => {
    const answers = [
        { type: 'MCP', output: { OkayOutput: 'Error: 0' } },
        { content: [], isError: false },
        { type: 'Bash', output: { ErrorOutput: 'a' } },
        'text',
        null
    ];

    expect(answers.map(mcpOutcomeOf)).toEqual(answers.map(() => 'ok'));
});
