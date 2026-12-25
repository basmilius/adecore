import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { certainlyWithin } from './acp-paths.ts';

describe('certainlyWithin', () => {
    let base = '';
    let cwd = '';
    const within = (path: string): boolean => certainlyWithin([cwd], cwd, path);

    beforeAll(() => {
        base = realpathSync(mkdtempSync(join(tmpdir(), 'acp-within-')));
        cwd = join(base, 'project');
        mkdirSync(join(cwd, 'src', 'deep'), { recursive: true });
        mkdirSync(join(base, 'elsewhere', 'deep'), { recursive: true });
        writeFileSync(join(cwd, 'src', 'a.ts'), '');
        symlinkSync(join(base, 'elsewhere', 'deep'), join(cwd, 'out'));
        symlinkSync(join(cwd, 'src', 'deep'), join(cwd, 'in'));
        symlinkSync(join(base, 'elsewhere', 'missing.ts'), join(cwd, 'dangling'));
        symlinkSync('loop', join(cwd, 'loop'));
        symlinkSync(cwd, join(base, 'alias'));
    });

    afterAll(() => {
        rmSync(base, { recursive: true, force: true });
    });

    test('takes a file in the folder, by any spelling that stays there', () => {
        for (const path of ['src/a.ts', './src/../src/a.ts', 'src//a.ts', 'in/a.ts', '..cache/a.ts', 'src/~/a.ts', join(cwd, 'src', 'a.ts')]) {
            expect([path, within(path)]).toEqual([path, true]);
        }

        expect(within(join(base, 'alias', 'src', 'a.ts'))).toBe(true);
        expect(certainlyWithin([join(base, 'alias')], join(base, 'alias'), 'src/a.ts')).toBe(true);
    });

    test('takes a file whose folder does not exist yet, unless it climbs out', () => {
        expect(within('new/folder/a.ts')).toBe(true);
        expect(within('new/../a.ts')).toBe(true);
        expect(within('new/../../a.ts')).toBe(false);
        expect(within('out/new/a.ts')).toBe(false);
        expect(certainlyWithin([join(base, 'later')], join(base, 'later'), 'src/a.ts')).toBe(true);
    });

    test('turns down a path beside the folder', () => {
        for (const path of ['../a.ts', '../project-two/a.ts', join(base, 'a.ts'), 'src/../../a.ts']) {
            expect([path, within(path)]).toEqual([path, false]);
        }
    });

    test('follows each symlink before the `..` after it', () => {
        expect(within('out/../a.ts')).toBe(false);
        expect(within(`${cwd}/out/../a.ts`)).toBe(false);
        expect(within('in/../a.ts')).toBe(true);
        // Inside by the disk, outside by the text: which one the agent means is not known.
        expect(within('in/../../a.ts')).toBe(false);
    });

    test('turns down a link to nothing, a link to itself and a file used as a folder', () => {
        expect(within('dangling')).toBe(false);
        expect(within('loop/a.ts')).toBe(false);
        expect(within('src/a.ts/b.ts')).toBe(false);
    });

    test('turns down what an agent may read as another path', () => {
        for (const path of [
            '',
            '~',
            '~/a.ts',
            '~someone/a.ts',
            '$HOME/a.ts',
            '%USERPROFILE%/a.ts',
            ' /a.ts',
            'dangling ',
            'src/a.ts\n',
            'vscode://file/a.ts'
        ]) {
            expect([path, within(path)]).toEqual([path, false]);
        }

        expect(within(pathToFileURL(join(cwd, 'src', 'a.ts')).href)).toBe(false);
    });

    test('takes another case of the folder only where the volume does', () => {
        const other = join(base, 'PROJECT');

        expect(within(join(other, 'src', 'new.ts'))).toBe(existsSync(other));
        expect(within('OUT/a.ts')).toBe(!existsSync(join(cwd, 'OUT')));
    });
});
