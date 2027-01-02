import type { Ref, RefCallback } from 'react';

/* React lets go of a ref through the cleanup it returned, and calls it with null only when it returned none. */
function attach<T>(ref: Ref<T> | undefined, node: T | null): () => void {
    if (typeof ref === 'function') {
        const cleanup = ref(node);

        // As React does: a callback typed to return nothing may still return a value that is no cleanup.
        return typeof cleanup === 'function' ? cleanup : () => void ref(null);
    }

    if (!ref) {
        return () => {};
    }

    ref.current = node;

    return () => {
        ref.current = null;
    };
}

export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
    return (node) => {
        const cleanups = refs.map((ref) => attach(ref, node));

        return () => cleanups.forEach((cleanup) => cleanup());
    };
}
