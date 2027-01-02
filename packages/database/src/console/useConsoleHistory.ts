import { useState } from 'react';
import type { DatabaseStorage } from '../actions.ts';
import { useDatabaseStorage } from '../client-context.ts';
import { addEntry, historyKey, parseHistory, serializeHistory, type HistoryEntry } from './history.ts';

interface Loaded {
    readonly key: string;
    readonly entries: readonly HistoryEntry[];
}

interface ConsoleHistory {
    readonly entries: readonly HistoryEntry[];
    record(entry: HistoryEntry): void;
    clear(): void;
}

function load(storage: DatabaseStorage | undefined, key: string): Loaded {
    return { key, entries: parseHistory(storage?.get(key) ?? null) };
}

/*
 * Adds a run to the list in the storage and returns that list. It is read again for every run, since another console on
 * the connection writes the same one. `null` without a storage, or with one that refused the list.
 */
function store(storage: DatabaseStorage | undefined, key: string, entry: HistoryEntry): readonly HistoryEntry[] | null {
    if (storage === undefined) {
        return null;
    }

    const entries = addEntry(load(storage, key).entries, entry);
    const written = serializeHistory(entries);
    storage.set(key, written);

    return storage.get(key) === written ? entries : null;
}

/* The runs of one connection, kept in the app's storage when it has one and for the life of the console when it has not. */
export function useConsoleHistory(connectionId: string): ConsoleHistory {
    const storage = useDatabaseStorage();
    const key = historyKey(connectionId);
    const [state, setState] = useState<Loaded>(() => load(storage, key));

    if (state.key !== key) {
        setState(load(storage, key));
    }

    const record = (entry: HistoryEntry): void => {
        const kept = store(storage, key, entry);

        setState((current) => (current.key === key ? { key, entries: kept ?? addEntry(current.entries, entry) } : current));
    };

    const clear = (): void => {
        storage?.set(key, null);
        setState({ key, entries: [] });
    };

    return { entries: state.entries, record, clear };
}
