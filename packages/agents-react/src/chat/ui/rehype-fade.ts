import type { HastNode, HastParent } from './hast';
import { CHIP_TAG } from './rehype-chips';

export const FADE_CLASS = 'chat-fade';

// A reply written out of sight, which appears in one piece rather than a word at a time.
export const WHOLE_FADE_CLASS = 'chat-fade-whole';

// Code is read as one string by the renderer, and chips draw their own content without child fade spans.
const SKIPPED = new Set(['code', 'pre', CHIP_TAG]);

const WHITESPACE = /^\s+$/;

export function wordSegments(text: string): string[] {
    return text.split(/(\s+)/).filter((segment) => segment !== '');
}

export function isWhitespace(segment: string): boolean {
    return WHITESPACE.test(segment);
}

function wrap(parent: HastParent): void {
    parent.children = parent.children.flatMap((child): HastNode[] => {
        if (child.type === 'text') {
            return wordSegments(child.value).map((segment) =>
                isWhitespace(segment)
                    ? { type: 'text', value: segment }
                    : { type: 'element', tagName: 'span', properties: { className: [FADE_CLASS] }, children: [{ type: 'text', value: segment }] }
            );
        }

        if (child.type === 'element' && !SKIPPED.has(child.tagName)) {
            wrap(child);
        }

        return [child];
    });
}

/*
 * Every word of a reply that is still streaming in a span that fades in. Words only ever arrive at
 * the end, and the renderer keys a span by its place among the spans beside it, so the spans already
 * on screen keep their element and their fade does not start again.
 */
export function rehypeFadeWords() {
    return (tree: HastParent) => {
        wrap(tree);
    };
}
