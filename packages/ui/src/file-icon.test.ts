import { describe, expect, test } from 'bun:test';
import { fileIconFor, FILE_TREE_ICONS } from './file-icon.ts';

describe('fileIconFor', () => {
    test('picks the icon of the file type, with its hue', () => {
        expect(fileIconFor('apps/client/src/main.tsx')).toBe('seti-blue-react');
        expect(fileIconFor('state/files.ts')).toBe('seti-blue-typescript');
        expect(fileIconFor('index.php')).toBe('seti-purple-php');
        expect(fileIconFor('Main.kt')).toBe('seti-orange-kotlin');
        expect(fileIconFor('logo.png')).toBe('seti-purple-image');
    });

    test('gives every shader language the one shader icon', () => {
        for (const name of ['house.wgsl', 'house.wesl', 'sky.glsl', 'sky.vert', 'sky.frag', 'sky.hlsl', 'Sky.metal']) {
            expect(fileIconFor(name)).toBe('seti-purple-shader');
        }
    });

    test('reads the longest extension first', () => {
        expect(fileIconFor('Button.spec.ts')).toBe('seti-orange-typescript');
    });

    test('reads the whole name before a part of it, and a part before the extension', () => {
        expect(fileIconFor('tsconfig.json')).toBe('seti-blue-tsconfig');
        expect(fileIconFor('package.json')).toBe('seti-yellow-json');
        expect(fileIconFor('Dockerfile.dev')).toBe('seti-blue-docker');
    });

    test('keeps the icon of the type for a name that only holds the word of another icon', () => {
        expect(fileIconFor('styles/_mixins.scss')).toBe('seti-pink-sass');
        expect(fileIconFor('AudioMixer.tsx')).toBe('seti-blue-react');
        expect(fileIconFor('license-check.ts')).toBe('seti-blue-typescript');
        expect(fileIconFor('TodoList.tsx')).toBe('seti-blue-react');
        expect(fileIconFor('mix.exs')).toBe('seti-red-hex');
        expect(fileIconFor('LICENSE')).toBe('seti-yellow-license');
        expect(fileIconFor('TODO.md')).toBe('seti-blue-todo');
    });

    test('gives a dotfile the icon of the tool it configures', () => {
        expect(fileIconFor('.gitignore')).toBe('seti-gray-git');
        expect(fileIconFor('.editorconfig')).toBe('seti-gray-config');
    });

    test('gives an environment file the icon of `.env` whatever its suffix', () => {
        for (const name of ['.env', '.env.local', '.env.example', 'config/.env.production.local']) {
            expect(fileIconFor(name)).toBe('seti-gray-config');
        }
    });

    /* A path that ends in a separator is what the tree calls a directory. */
    test('falls back to the generic file icon for a directory', () => {
        expect(fileIconFor('apps/client/')).toBe('seti-plain-default');
    });

    test('falls back to the generic file icon for a type it does not know', () => {
        expect(fileIconFor('notes.qqq')).toBe('seti-plain-default');
    });
});

describe('FILE_TREE_ICONS', () => {
    /* A rule pointing at a symbol the sprite lacks draws an empty row in the tree. */
    test('points every rule at a symbol in its sprite', () => {
        const symbols = new Set([...(FILE_TREE_ICONS.spriteSheet ?? '').matchAll(/<symbol id="([^"]+)"/g)].map((match) => match[1]));

        const targets = [
            ...Object.values(FILE_TREE_ICONS.byFileName ?? {}),
            ...Object.values(FILE_TREE_ICONS.byFileExtension ?? {}),
            ...Object.values(FILE_TREE_ICONS.byFileNameContains ?? {}),
            ...Object.values(FILE_TREE_ICONS.remap ?? {})
        ];

        expect(targets.filter((target) => typeof target !== 'string' || !symbols.has(target))).toEqual([]);
    });
});
