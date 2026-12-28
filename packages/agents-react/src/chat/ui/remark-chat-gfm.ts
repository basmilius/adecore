import remarkGfm from 'remark-gfm';
import type { Processor } from 'unified';

/*
 * GFM where one tilde is a tilde, since "20~30 s" means about. A plugin of its own and not an options
 * tuple, which would have the parse cache build a processor for every text.
 */
export function remarkChatGfm(this: Processor): void {
    remarkGfm.call(this, { singleTilde: false });
}
