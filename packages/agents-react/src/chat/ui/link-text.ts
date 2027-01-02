import { Children, isValidElement, type ReactNode } from 'react';

/* The text of what a link holds, also while each of its words fades in inside an element of its own. */
export function linkText(children: ReactNode): string {
    return Children.toArray(children)
        .map((child) =>
            typeof child === 'string' || typeof child === 'number'
                ? String(child)
                : isValidElement<{ children?: ReactNode }>(child)
                  ? linkText(child.props.children)
                  : ''
        )
        .join('');
}
