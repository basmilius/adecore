/* The sentence of an error, for a person to read. One that crossed an Electron bridge (`ipcRenderer.invoke`)
   carries Electron's own prefix, which says nothing to a person. A throw that is not an Error has no
   sentence in it, so a caller that knows the step names it. */

export function messageOf(e: unknown, fallback?: string): string {
    return (e instanceof Error ? e.message : (fallback ?? String(e))).replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');
}
