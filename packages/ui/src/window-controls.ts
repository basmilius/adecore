import { createContext, useSyncExternalStore } from 'react';

/* The app hands it over once, before the first render, from what its shell reports for the window. */
export interface WindowControlsSource {
    /* The width to keep free at the start of the first column, in pixels; `null` where the window draws no controls there. */
    inset(): number | null;

    subscribe(onChange: () => void): () => void;
}

let source: WindowControlsSource = { inset: () => null, subscribe: () => () => {} };

/* Answers the source it replaced, so a test can put that one back. */
export function setWindowControlsSource(next: WindowControlsSource): WindowControlsSource {
    const previous = source;
    source = next;

    return previous;
}

function subscribe(onChange: () => void): () => void {
    return source.subscribe(onChange);
}

function inset(): number | null {
    return source.inset();
}

/* How far from the window's left edge what reads it begins, such as a header beside a rail, so the rail is not kept free twice. */
export const WindowControlsOffsetContext = createContext(0);

/* The width to keep free for the window's own controls, or `undefined` where there are none or they are hidden, as in fullscreen. */
export function useWindowControlsInset(): number | undefined {
    return useSyncExternalStore(subscribe, inset, inset) ?? undefined;
}
