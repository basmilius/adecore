import { isUiComponent, type UiComponentName, type UiViewNode } from '@adecore/intelligent-ui';
import { uiBlockHead } from './node-text';
import type { UiRenderContext } from './render-context';

/* One part of a card, between two hairlines: a component, or a run of text, buttons or controls that stand together. */
export interface UiPart {
    id: string;
    nodes: readonly UiViewNode[];
    kind: 'text' | 'buttons' | 'controls' | 'node';
    /* Draws up to the edges of the card, so its rows and cells pad themselves. */
    flush: boolean;
}

const LINKS = new Set(['File', 'Diff', 'Commit', 'Node', 'Ref']);

/* Controls of one line, which read as one form without a hairline between them. */
const CONTROLS = new Set(['Switch', 'Slider', 'Segmented', 'Select', 'NumberField']);

/* Kinds whose rows, cells or picture reach the edges of the card. */
const FLUSH = new Set(['Stats', 'EntityList', 'Sections', 'Alternatives', 'Tabs', 'Columns', 'Checks', 'Findings', 'Changes', 'CodeBlock', 'Model', 'Choices']);

/* What stands in the text of a reply without a border: words, links, a remark and a picture. */
const LOOSE = new Set(['$text', 'Tag', 'Keys', 'File', 'Diff', 'Commit', 'Node', 'Ref', 'Callout', 'Image', 'Quote', 'Button']);

/* Parts that only go with the one a block is about. */
const BESIDE = new Set(['$text', 'Tag', 'Keys', 'File', 'Commit', 'Node', 'Ref', 'Callout', 'Quote', 'Sources', 'Button', 'Choices', ...CONTROLS]);

/* Kinds that name themselves over their part when no Summary does. */
const SELF_NAMED = new Set<string>(['Alternatives', 'Steps', 'Gallery', 'Compare', 'Changes', 'Diff', 'Checks', 'Findings']);

export function uiIsInline(node: UiViewNode): boolean {
    if (node.type === '$text') {
        return true;
    }

    if (node.error !== undefined) {
        return false;
    }

    // An open Diff is a part of its own, also while its host has not answered or never will.
    const chip = LINKS.has(node.type) && node.children.length === 0 && !(node.type === 'Diff' && node.props.open === true);

    return node.type === 'Tag' || node.type === 'Keys' || chip;
}

export function uiIsBlank(node: UiViewNode): boolean {
    return node.type === '$text' && String(node.props.text ?? '').trim() === '';
}

/* Whether the host read the change of an open Diff, which then draws as code up to the edges. */
export function uiHasPatch(node: UiViewNode, context: UiRenderContext | undefined): boolean {
    return node.type === 'Diff' && node.error === undefined && node.props.open === true && context?.diff?.(node.id)?.state === 'patch';
}

function kindOf(node: UiViewNode): UiPart['kind'] {
    if (uiIsInline(node)) {
        return 'text';
    }

    if (node.error !== undefined) {
        return 'node';
    }

    return node.type === 'Button' ? 'buttons' : CONTROLS.has(node.type) ? 'controls' : 'node';
}

/* The parts of a block or a tab in their order. Whitespace between two components is no part, and never splits a run. */
export function uiParts(nodes: readonly UiViewNode[], context?: UiRenderContext): UiPart[] {
    const parts: { id: string; kind: UiPart['kind']; nodes: UiViewNode[]; flush: boolean }[] = [];

    for (const node of nodes) {
        const last = parts.at(-1);
        const kind = kindOf(node);

        if (uiIsBlank(node)) {
            // Inside a run of text it is the space between two words or links.
            if (last?.kind === 'text') {
                last.nodes.push(node);
            }

            continue;
        }

        if (last !== undefined && kind !== 'node' && last.kind === kind) {
            last.nodes.push(node);

            continue;
        }

        parts.push({ id: node.id, kind, nodes: [node], flush: node.error === undefined && (FLUSH.has(node.type) || uiHasPatch(node, context)) });
    }

    return parts;
}

export interface UiBlockLayout {
    /* The Summary over the card, or null. */
    summary: UiViewNode | null;
    /* The one component the block is about, or null when it has none or several. Its totals stand in the head. */
    main: UiViewNode | null;
    /* The kind that gives the head its icon: the first component that is not beside the point. */
    kind: UiComponentName | null;
    /* Whether the head shows without a Summary, named by `main`. */
    named: boolean;
    /* Words, links and pictures only: no card around them. */
    loose: boolean;
    parts: UiPart[];
}

function isLoose(node: UiViewNode): boolean {
    return node.type === 'Choices' || (LOOSE.has(node.type) && node.error === undefined && !(node.type === 'Diff' && node.props.open === true));
}

export function uiBlockLayout(nodes: readonly UiViewNode[], context?: UiRenderContext): UiBlockLayout {
    const summary = uiBlockHead(nodes) === null ? null : nodes[0]!;
    const rest = summary === null ? nodes : nodes.slice(1);
    const about = rest.filter((node) => node.error === undefined && isUiComponent(node.type) && !BESIDE.has(node.type));
    const main = about.length === 1 ? about[0]! : null;

    return {
        summary,
        main,
        kind: (about[0]?.type as UiComponentName | undefined) ?? null,
        named: summary === null && main !== null && SELF_NAMED.has(main.type) && (main.type !== 'Diff' || uiHasPatch(main, context)),
        loose: summary === null && nodes.length > 0 && nodes.every(isLoose),
        parts: uiParts(rest, context)
    };
}

/* How many parts of a block this version draws as their text, wherever they stand. */
export function uiUnknownParts(nodes: readonly UiViewNode[]): UiViewNode[] {
    return nodes.flatMap((node) => (node.type !== '$text' && !isUiComponent(node.type) ? [node] : uiUnknownParts(node.children)));
}
