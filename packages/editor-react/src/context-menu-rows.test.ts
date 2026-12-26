import { describe, expect, test } from 'bun:test';
import { menuGroupsOf } from './context-menu-rows.ts';

function ids(rows: readonly { id: string }[]): string[] {
    return rows.map((row) => row.id);
}

describe('the rows of the editor context menu', () => {
    test('put every way to jump in the Go to group, declaration among them', () => {
        const groups = menuGroupsOf(() => true);

        expect(ids(groups.goTo)).toEqual(['definition', 'declaration', 'typeDefinition', 'implementation']);
        expect(ids(groups.references)).toEqual(['peekReferences', 'callHierarchy', 'typeHierarchy']);
        expect(ids(groups.changes)).toEqual(['renameSymbol', 'codeActions']);
    });

    test('hold only what a server answers, so a group can end up empty', () => {
        const groups = menuGroupsOf((method) => method === 'textDocument/declaration' || method === 'textDocument/rename');

        expect(ids(groups.goTo)).toEqual(['declaration']);
        expect(ids(groups.references)).toEqual([]);
        expect(ids(groups.changes)).toEqual(['renameSymbol']);
    });
});
