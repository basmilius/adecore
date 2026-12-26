import { parsePatch } from './patch-parser.ts';
import { lineMatcher } from './text.ts';

/* Which side a patch says the file is missing on, read from its header so no line of the file can pass for it. */
export function missingSides(patch: string): { old: boolean; new: boolean } {
    const start = patch.search(/^@@/m);
    const header = start === -1 ? patch : patch.slice(0, start);

    return { old: /^--- \/dev\/null$/m.test(header), new: /^\+\+\+ \/dev\/null$/m.test(header) };
}

/* A patch cut off before its hunks end fits nothing. */
export function patchFits(patch: string, oldText: string, newText: string, ignoreWhitespace: boolean): boolean {
    const { hunks, partial } = parsePatch(patch);

    if (partial) {
        return false;
    }

    const oldLines = oldText.split('\n');
    const newLines = newText.split('\n');
    const same = lineMatcher(ignoreWhitespace);

    for (const hunk of hunks) {
        let oldAt = hunk.oldStart;
        let newAt = hunk.newStart;

        for (const { kind, text } of hunk.lines) {
            if (kind !== 'insert') {
                if (!same(text, oldLines[oldAt])) {
                    return false;
                }

                oldAt += 1;
            }

            if (kind !== 'delete') {
                if (!same(text, newLines[newAt])) {
                    return false;
                }

                newAt += 1;
            }
        }
    }

    return hunks.length > 0;
}
