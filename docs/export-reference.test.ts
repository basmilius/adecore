import { expect, test } from 'bun:test';
import { exportRows } from './.vitepress/export-reference.ts';
import { absolute } from './published-exports.ts';

function rowOf(entry: string, name: string) {
    return exportRows(absolute(entry)).find((row) => row.name === name);
}

test('follows a re-export with a .js specifier to the module that declares it', () => {
    expect(rowOf('packages/service/src/index.ts', 'launchdManager')).toEqual({
        name: 'launchdManager',
        kind: 'function',
        file: 'packages/service/src/manager.ts'
    });
});

test('names the kind of a default export that is re-exported under a name', () => {
    expect(rowOf('packages/agents-react/src/chat/ui/index.ts', 'DiffPool')?.kind).toBe('component');
});

test('follows a re-export from another package for its kind', () => {
    expect(rowOf('packages/editor/src/index.ts', 'findTodos')?.kind).toBe('function');
    expect(rowOf('packages/agents/src/chat/index.ts', 'toolFileEdit')?.kind).toBe('function');
});
