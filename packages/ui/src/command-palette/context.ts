import { createContext, useContext, type RefObject } from 'react';

interface PaletteRefs {
    /* For the popup to put the focus in when it opens: a control before it would take it otherwise. */
    input: RefObject<HTMLInputElement | null>;

    /* For the root to scroll back to the top when the query changes. */
    list: RefObject<HTMLDivElement | null>;

    highlight(row: Element): void;
    virtualScroll: RefObject<((index: number, reason: string) => void) | null>;
}

export const PaletteRefsContext = createContext<PaletteRefs | null>(null);

export function useCommandPaletteVirtualScroll(): PaletteRefs['virtualScroll'] | null {
    return useContext(PaletteRefsContext)?.virtualScroll ?? null;
}

interface EngineChange {
    readonly reason: string;
    readonly event?: Event;
}

/* What the root decides and the engine's root, inside the popup, needs. */
export interface CommandOptions {
    readonly query: string;
    readonly highlight: string | null;
    onQueryChange(query: string, details: EngineChange): void;
    onHighlight(key: string | null, details: EngineChange & { readonly index: number }): void;
    readonly items: { value: string; label: string }[] | undefined;
}

export const CommandOptionsContext = createContext<CommandOptions | null>(null);
