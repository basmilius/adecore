import { expect, test } from 'bun:test';
import { folderOf, relativeTo } from './paths.ts';

test('a path is relative only to a folder it is in', () => {
    expect(relativeTo('/work/src/a.ts', '/work')).toBe('src/a.ts');
    expect(relativeTo('/workshop/a.ts', '/work')).toBe('/workshop/a.ts');
    expect(relativeTo('/work/a.ts', '')).toBe('/work/a.ts');
});

test('a Windows path is split at its backslashes', () => {
    expect(relativeTo('C:\\work\\src\\a.ts', 'C:\\work')).toBe('src\\a.ts');
    expect(folderOf('src\\lib\\a.ts')).toBe('src\\lib');
    expect(folderOf('a.ts')).toBe('');
});
