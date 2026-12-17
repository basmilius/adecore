/* Just the part of mdast this plugin touches; the package's own types are not a dependency here. */
interface MdastNode {
    type: string;
    value?: string;
    children?: MdastNode[];
    position?: unknown;
}

// Parents whose children are blocks, where a bare text node would stand outside any paragraph.
const FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

// Models write `<br>` in table cells, the one place markdown has no line break of its own.
const LINE_BREAK_TAG = /^<\/?br\s*\/?>$/i;

function isLineBreakTag(node: MdastNode): boolean {
    return LINE_BREAK_TAG.test(node.value?.trim() ?? '');
}

/* Replaces every `html` node below `parent` with what `convert` makes of it, or leaves it when that is null. */
function rewriteHtml(parent: MdastNode, convert: (node: MdastNode) => MdastNode | null): void {
    if (parent.children === undefined) {
        return;
    }

    const flow = FLOW_PARENTS.has(parent.type);

    parent.children = parent.children.map((child): MdastNode => {
        if (child.type !== 'html') {
            rewriteHtml(child, convert);

            return child;
        }

        const converted = convert(child);

        if (converted === null) {
            return child;
        }

        return flow ? { type: 'paragraph', position: child.position, children: [converted] } : converted;
    });
}

/*
 * Raw HTML in a message as the characters a person typed. react-markdown drops an `html` node, so
 * "the <span> element" without backticks would lose the tag. A line break tag is the one exception and
 * becomes a break. Runs before `remark-breaks`, so the
 * newlines of an HTML block still become line breaks.
 */
export function remarkHtmlAsText() {
    return (tree: MdastNode) => {
        rewriteHtml(tree, (node) => (isLineBreakTag(node) ? { type: 'break', position: node.position } : { ...node, type: 'text' }));
    };
}

/* Only the line break tags of a reply as breaks, so every other tag stays as react-markdown draws it. */
export function remarkLineBreakTags() {
    return (tree: MdastNode) => {
        rewriteHtml(tree, (node) => (isLineBreakTag(node) ? { type: 'break', position: node.position } : null));
    };
}
