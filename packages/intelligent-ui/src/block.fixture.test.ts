/* The block most tests of this package compile. Named as a test so the package does not ship it; it holds none. */

import { compileUiBlock, type UiBlock } from './compiler.ts';

export function block(source: string, final = true): UiBlock {
    return compileUiBlock(source, { id: 'chat:item:block', final });
}
