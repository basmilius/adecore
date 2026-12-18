import { createContext, use } from 'react';
import type { DatabaseAction, DatabaseFiles, DatabaseNotice, DatabaseStorage } from './actions.ts';
import type { DatabaseClient } from './client/types.ts';
import type { NumberNotation } from './number-notation.ts';

interface DatabaseContextValue {
    readonly client: DatabaseClient;
    readonly onAction: ((action: DatabaseAction) => void) | undefined;
    readonly onNotice: ((notice: DatabaseNotice) => void) | undefined;
    readonly storage: DatabaseStorage | undefined;
    readonly files: DatabaseFiles | undefined;
    readonly numberNotation: NumberNotation;
}

export const DatabaseContext = createContext<DatabaseContextValue | null>(null);

function useDatabaseContext(): DatabaseContextValue {
    const value = use(DatabaseContext);

    if (value === null) {
        throw new Error('A database view needs a DatabaseProvider above it.');
    }

    return value;
}

export function useDatabaseClient(): DatabaseClient {
    return useDatabaseContext().client;
}

/* Hands an action to the app, or `undefined` when the app takes none, so a view can leave out what would go nowhere. */
export function useDatabaseAction(): ((action: DatabaseAction) => void) | undefined {
    return useDatabaseContext().onAction;
}

/* Hands a notice to the app, or `undefined` when the app takes none and the view shows it itself. */
export function useDatabaseNotice(): ((notice: DatabaseNotice) => void) | undefined {
    return useDatabaseContext().onNotice;
}

export function useDatabaseStorage(): DatabaseStorage | undefined {
    return useDatabaseContext().storage;
}

/* The app's file dialogs; export and import stay hidden without them. */
export function useDatabaseFiles(): DatabaseFiles | undefined {
    return useDatabaseContext().files;
}

/* Read without the guard of the other hooks, so a grid drawn on its own, such as in a test, writes numbers as the database does. */
export function useNumberNotation(): NumberNotation {
    return use(DatabaseContext)?.numberNotation ?? 'database';
}
