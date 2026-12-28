const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/*
 * The lines a patch adds and removes. A hunk says how many lines it holds, so a changed line that reads as
 * a file header counts and a real header does not; a patch without any hunk is counted by its signs alone.
 */
export function patchCounts(patch: string): { added: number; removed: number } {
    const lines = patch.split('\n');

    if (!lines.some((line) => HUNK.test(line))) {
        return {
            added: lines.filter((line) => line.startsWith('+') && !line.startsWith('+++')).length,
            removed: lines.filter((line) => line.startsWith('-') && !line.startsWith('---')).length
        };
    }

    let before = 0;
    let after = 0;
    let added = 0;
    let removed = 0;

    for (const line of lines) {
        if (before <= 0 && after <= 0) {
            const header = HUNK.exec(line);

            if (header !== null) {
                before = Number(header[1] ?? 1);
                after = Number(header[2] ?? 1);
            }
        } else if (line.startsWith('+')) {
            after -= 1;
            added += 1;
        } else if (line.startsWith('-')) {
            before -= 1;
            removed += 1;
        } else if (!line.startsWith('\\')) {
            before -= 1;
            after -= 1;
        }
    }

    return { added, removed };
}
