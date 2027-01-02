/* A path inside `folder` relative to it; any other path, and every path without a folder, as it is. */
export function relativeTo(path: string, folder: string): string {
    return folder !== '' && path.startsWith(folder) && /^[\\/]/.test(path.slice(folder.length)) ? path.slice(folder.length + 1) : path;
}

/* Where the last slash of a path stands, or the last backslash of a Windows one, at or before `from`; -1 without one. */
export function lastSeparatorIn(path: string, from = path.length): number {
    return Math.max(path.lastIndexOf('/', from), path.lastIndexOf('\\', from));
}

export function folderOf(path: string): string {
    return path.slice(0, Math.max(0, lastSeparatorIn(path)));
}

export function basenameOf(path: string): string {
    return path.slice(lastSeparatorIn(path) + 1);
}
