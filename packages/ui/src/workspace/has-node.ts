import type { ReactNode } from 'react';

export function hasNode(node: ReactNode): boolean {
    return node !== undefined && node !== null && node !== false;
}
