import { lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { isWithin } from '@adecore/utils/path';

// What an agent may expand or trim before it opens the file: white space on either side, `~`, a variable, or nothing at all.
const EXPANDED = /^(?:$|[\s~$%])|\s$/;

// A `file:` URL or any other scheme, and on Windows a drive without a slash, which is relative to a folder of its own.
const SCHEME = /^[a-z][a-z\d+.-]*:/i;

/*
 * Where an absolute path ends up on disk. Every symlink is followed before a later `..` climbs out of it, and what
 * exists takes the case the volume has for it. What does not exist yet keeps its name. Null where the disk does not
 * say, such as for a link to nothing, which a write would follow.
 */
function landingOf(path: string): string | null {
    const { root } = parse(path);
    let landing = root;

    for (const name of path.slice(root.length).split(sep === '\\' ? /[\\/]/ : sep)) {
        const next = join(landing, name);

        try {
            landing = realpathSync.native(next);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !isFree(landing, next)) {
                return null;
            }

            landing = next;
        }
    }

    return landing;
}

/*
 * Whether a write could make `path` in `parent`: no entry has the name, a link to nothing included, and the parent is
 * no file. Windows answers ENOENT for a path below a file, where other systems say ENOTDIR.
 */
function isFree(parent: string, path: string): boolean {
    try {
        return lstatSync(path, { throwIfNoEntry: false }) === undefined && statSync(parent, { throwIfNoEntry: false })?.isDirectory() !== false;
    } catch {
        return false;
    }
}

/*
 * A path an agent named, relative to `cwd`, that does not certainly lie in one of the folders, with where it leads when
 * the disk says so; null for one that does. An agent may resolve `..` in the text or leave it to the disk, and past a
 * symlink those are two files, so both have to lie inside.
 */
export function strayPath(folders: readonly string[], cwd: string, path: string): { landing: string | null } | null {
    if (EXPANDED.test(path) || (!isAbsolute(path) && SCHEME.test(path))) {
        return { landing: null };
    }

    const homes = folders.map((folder) => landingOf(resolve(folder)));
    const onDisk = isAbsolute(path) ? path : `${resolve(cwd)}${sep}${path}`;

    for (const reading of [onDisk, resolve(cwd, path)]) {
        const landing = landingOf(reading);

        if (landing === null || !homes.some((home) => home !== null && isWithin(home, landing))) {
            return { landing };
        }
    }

    return null;
}

export function certainlyWithin(folders: readonly string[], cwd: string, path: string): boolean {
    return strayPath(folders, cwd, path) === null;
}
