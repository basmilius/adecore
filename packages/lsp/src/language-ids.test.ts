import { describe, expect, it } from 'bun:test';
import { documentLanguageId, lspLanguageId, lspLanguageIdOf } from './language-ids.ts';

describe('the LSP id of a language', () => {
    it('leaves a language it does not list as it is, or as unknown', () => {
        expect(lspLanguageId('dockerfile')).toBe('dockerfile');
        expect(lspLanguageId('typescriptreact')).toBe('typescriptreact');
        expect(lspLanguageId('unknown')).toBe('unknown');
        expect(lspLanguageIdOf('unknown')).toBeNull();
        expect(lspLanguageIdOf(undefined)).toBeNull();
    });
});

describe('the language id a document opens with', () => {
    it('opens a JSON file that allows comments as JSONC and any other as JSON', () => {
        expect(documentLanguageId('json', 'tsconfig.json')).toBe('jsonc');
        expect(documentLanguageId('json', 'packages/app/tsconfig.build.json')).toBe('jsonc');
        expect(documentLanguageId('json', '.vscode/settings.json')).toBe('jsonc');
        expect(documentLanguageId('json', 'package.json')).toBe('json');
        expect(documentLanguageId('tsx', 'a.tsx')).toBe('typescriptreact');
    });
});
