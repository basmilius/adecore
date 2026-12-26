/*
 * What the render tests share to draw into a page of their own. Named as a test so the package does not
 * ship it; it holds none.
 */
import type { createPage } from '@adecore/editor/testing';

/* Sets the globals `values` names. Answers the function that puts back every one of them as it was. */
export function lendGlobals(values: Record<string, unknown>): () => void {
    const previous = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

    for (const [name, value] of Object.entries(values)) {
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }

    return () => {
        for (const [name, descriptor] of previous) {
            if (descriptor === undefined) {
                Reflect.deleteProperty(globalThis, name);
            } else {
                Object.defineProperty(globalThis, name, descriptor);
            }
        }
    };
}

/*
 * Makes the page's window, document and element classes the global ones, plus whatever else `extra` names,
 * and tells React it may wait on `act`. Answers the function that puts back every global as it was.
 */
export function lendPage({ window }: ReturnType<typeof createPage>, extra: Record<string, unknown> = {}): () => void {
    return lendGlobals({
        window,
        document: window.document,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        IS_REACT_ACT_ENVIRONMENT: true,
        ...extra
    });
}
