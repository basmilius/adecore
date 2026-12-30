import { describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import { TOOL_CATALOG, toolSentenceKey } from './tool-catalog';
import { isFileChange, readImagePath, toolSummary, toolSummaryIsPath } from './tools';

describe('the tool catalog', () => {
    test('has a sentence for every name that groups, which locales.test.ts then holds Dutch to', () => {
        for (const [name, tool] of Object.entries(TOOL_CATALOG)) {
            if (!tool.grouped) {
                continue;
            }

            expect(i18next.exists(toolSentenceKey(name), { count: 2 }), name).toBe(true);
        }

        // The one name that says it has none, so the check above is not passing on an empty answer.
        expect(TOOL_CATALOG.NotebookRead?.grouped).toBe(false);
        expect(i18next.exists('agent-chat:group.tools.NotebookRead', { count: 2 })).toBe(false);
    });

    test('has the word every row opens with', () => {
        for (const { word } of Object.values(TOOL_CATALOG)) {
            expect(i18next.exists(`agent-chat:work.tools.${word}`), word).toBe(true);
        }
    });

    test('reads the line of a call out of the keys its entry names', () => {
        expect(toolSummary('ApplyPatch', { summary: 'a.ts, b.ts', changes: [] })).toBe('a.ts, b.ts');
        expect(toolSummary('TodoWrite', { todos: [{ content: 'write the thing' }] })).toBe('');
        expect(toolSummary('Bash', { description: 'run the tests', command: 'bun test' })).toBe('run the tests');
    });

    test('reads PowerShell as a shell, in the sentence of Bash', () => {
        expect(toolSummary('PowerShell', { command: 'Get-ChildItem', description: 'List files' })).toBe('List files');
        expect(toolSentenceKey('PowerShell')).toBe('agent-chat:group.tools.Bash');
        expect(toolSentenceKey('Read')).toBe('agent-chat:group.tools.Read');
    });

    // An MCP tool is never in the table, and the first string it was given still beats nothing.
    test('falls back to the first string of an input it has no entry for', () => {
        expect(toolSummary('mcp__thing__do', { target: 'the thing' })).toBe('the thing');
    });

    test('says which calls change a file and which read an image', () => {
        expect(isFileChange('ApplyPatch')).toBe(true);
        expect(isFileChange('MultiEdit')).toBe(true);
        expect(isFileChange('Read')).toBe(false);
        expect(readImagePath('NotebookRead', { file_path: '/a/plot.png' })).toBe('/a/plot.png');
        expect(readImagePath('Edit', { file_path: '/a/plot.png' })).toBeNull();
    });
});

describe('toolSummaryIsPath', () => {
    test('a file call is about its path', () => {
        expect(toolSummaryIsPath('Read', { file_path: '/repo/src/index.ts' })).toBe(true);
        expect(toolSummaryIsPath('NotebookEdit', { notebook_path: 'analysis.ipynb' })).toBe(true);
    });

    test('a command, a pattern or an unknown tool is not', () => {
        expect(toolSummaryIsPath('Bash', { command: 'ls' })).toBe(false);
        expect(toolSummaryIsPath('Grep', { pattern: 'src/.*' })).toBe(false);
        expect(toolSummaryIsPath('mcp__fs__read', { file_path: 'a.ts' })).toBe(false);
        expect(toolSummaryIsPath('Read', null)).toBe(false);
    });
});
