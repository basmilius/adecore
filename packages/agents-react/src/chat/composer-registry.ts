interface ComposerRegistry<T> {
    register(key: string, entry: T): () => void;

    /* Undefined when no composer under that key is on screen. */
    latest(key: string): T | undefined;
}

/*
 * What the composers on screen hand to whoever acts on them from outside, by chat. One chat can have
 * two composers on screen; the one that came last answers, and the one before takes over when it goes.
 */
export function createComposerRegistry<T>(): ComposerRegistry<T> {
    const entries = new Map<string, T[]>();

    return {
        register: (key, entry) => {
            entries.set(key, [...(entries.get(key) ?? []), entry]);

            return () => {
                const left = (entries.get(key) ?? []).filter((other) => other !== entry);

                if (left.length > 0) {
                    entries.set(key, left);
                } else {
                    entries.delete(key);
                }
            };
        },
        latest: (key) => entries.get(key)?.at(-1)
    };
}
