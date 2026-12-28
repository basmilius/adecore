import { expect, test } from 'bun:test';
import { patchCounts } from './patch-counts';

test('counts a changed line that reads as a file header, and no header of a file', () => {
    const patch = [
        '--- a/q.sql',
        '+++ b/q.sql',
        '@@ -1,2 +1,2 @@',
        '--- the old note',
        '+++ the new note',
        ' select 1',
        '--- a/two',
        '+++ b/two',
        '@@ -0,0 +1 @@',
        '+x'
    ].join('\n');

    expect(patchCounts(patch)).toEqual({ added: 2, removed: 1 });
});

test('counts a patch without hunks by its signs', () => {
    expect(patchCounts('--- a\n+++ b\n-old\n+new\n+more')).toEqual({ added: 2, removed: 1 });
});
