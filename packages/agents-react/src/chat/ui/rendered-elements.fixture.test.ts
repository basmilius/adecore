/* What the tests of the markdown plugins read a reply by. Named as a test so the package does not ship it; it holds none. */
import { isValidElement, type ReactElement, type ReactNode } from 'react';

export interface Rendered {
    type: string;
    key: string | null;
    props: { children?: ReactNode; 'data-chip'?: string; 'data-value'?: string };
}

/* The elements react-markdown hands React, flattened, without rendering them into a DOM. */
export function elementsOf(node: ReactNode): Rendered[] {
    if (Array.isArray(node)) {
        return node.flatMap(elementsOf);
    }

    if (!isValidElement(node)) {
        return [];
    }

    const { type, key, props } = node as ReactElement<Rendered['props']>;
    const own = typeof type === 'string' ? [{ type, key, props }] : [];

    return [...own, ...elementsOf(props.children)];
}
