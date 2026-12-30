import { attachmentTokenRanges } from '@adecore/agent-contracts';
import type { Processor } from 'unified';
import { draftChipRanges } from '../draft-chips';
import { codeRangesIn, composerMarkdown } from '../label-pills';
import type { ChipRange } from '../mentions';
import { CHIP_TAG, messagePills, remarkImageChips, type ChipNotes, type ChipOptions, type MessagePill } from './rehype-chips';

export interface SourceChipOptions extends ChipOptions {
    /** How many pictures and other files the labels of the text may name. */
    imageCount: number;
    fileCount: number;
}

interface MarkdownNode {
    type: string;
    value?: string;
    children?: MarkdownNode[];
    position?: { start: { offset?: number }; end: { offset?: number } };
    data?: { hName: string; hProperties: Record<string, string> };
}

interface CoveredChip {
    kind: ChipRange['kind'];
    value: string;
    text: string;
}

interface CoveredText {
    text: string;

    /** What each stand-in character covers. */
    chips: ReadonlyMap<string, CoveredChip>;

    /** Finds any stand-in whole. Null without chips. */
    pattern: RegExp | null;
}

// The private use area. Markdown reads one of these as a letter, so nothing in a covered chip is markup.
const FIRST_COVER = 0xe000;
const LAST_COVER = 0xf8ff;

// What Markdown can draw without its text, or with an address: covering a name may never make or break one of these.
const KEPT = new Set(['link', 'linkReference', 'image', 'imageReference', 'definition', 'footnoteReference', 'footnoteDefinition', 'html', 'table']);

// A text without any of these characters holds none of `KEPT`, but for a bare address.
const MAY_HOLD_KEPT = /[[<|]/;

/*
 * The text with every file, skill and reference the composer drew in it covered by one repeated character,
 * at the same length, so the source offsets Markdown gives still point into the text as it was written.
 * A model or an account is left to `rehypeChips`, since the composer takes the Markdown right behind one
 * into its id. Null when a name holds a line break, which decides where a block of the text starts.
 */
function coverChips(text: string, { mentions = [], skills = [], references = [], imageCount, fileCount }: SourceChipOptions): CoveredText | null {
    const images = attachmentTokenRanges(text, { images: imageCount, files: fileCount });
    const taken = { code: codeRangesIn(composerMarkdown.parse(text)), images, quotes: [] };
    const ranges = draftChipRanges(text, { mentions, skills, references }, taken).filter((range) => range.kind !== 'model' && range.kind !== 'account');
    const covers = new Map<string, string>();
    const chips = new Map<string, CoveredChip>();
    const patterns: string[] = [];
    let next = FIRST_COVER;
    let covered = '';
    let cursor = 0;

    for (const range of ranges) {
        const spelled = text.slice(range.from, range.to);
        const key = `${range.kind}\u0000${range.value}\u0000${spelled}`;
        let cover = covers.get(key);

        if (/[\r\n]/.test(spelled)) {
            return null;
        }

        if (cover === undefined) {
            // An icon a person pasted may be one of these, and stays what it is.
            while (next <= LAST_COVER && text.includes(String.fromCharCode(next))) {
                next += 1;
            }

            if (next > LAST_COVER) {
                return null;
            }

            cover = String.fromCharCode(next);
            next += 1;
            covers.set(key, cover);
            chips.set(cover, { kind: range.kind, value: range.value, text: spelled });
            patterns.push(`${cover}{${spelled.length}}`);
        }

        covered += text.slice(cursor, range.from) + cover.repeat(spelled.length);
        cursor = range.to;
    }

    return { text: covered + text.slice(cursor), chips, pattern: patterns.length === 0 ? null : new RegExp(patterns.join('|'), 'g') };
}

function keptNodes(node: MarkdownNode): MarkdownNode[] {
    const below = node.children?.flatMap(keptNodes) ?? [];

    return KEPT.has(node.type) ? [node, ...below] : below;
}

/*
 * Gives every link, image and the like of the covered tree the address and words it has in the tree of the
 * text as it was typed. False when the two trees do not hold the same ones at the same places.
 */
function takeKept(tree: MarkdownNode, typed: MarkdownNode): boolean {
    const nodes = keptNodes(tree);
    const originals = keptNodes(typed);

    const same = (node: MarkdownNode, original: MarkdownNode | undefined): boolean =>
        node.type === original?.type &&
        node.position?.start.offset === original.position?.start.offset &&
        node.position?.end.offset === original.position?.end.offset;

    if (nodes.length !== originals.length || !nodes.every((node, index) => same(node, originals[index]))) {
        return false;
    }

    for (const [index, node] of nodes.entries()) {
        // The text of a tag is drawn as text, so the chips in it stay covered until they are put back.
        const { children: _children, position: _position, value: _value, ...words } = originals[index]!;
        Object.assign(node, words);
    }

    return true;
}

/* Whether the labels of files draw the same pills in both texts, which a row that numbers its files counts on. */
function samePills(covered: string, typed: string, { imageCount, fileCount }: SourceChipOptions): boolean {
    const [pills, originals] = [covered, typed].map((text) => messagePills(text, { images: imageCount, files: fileCount })) as [MessagePill[], MessagePill[]];

    return pills.length === originals.length && pills.every(({ kind, n }, index) => kind === originals[index]!.kind && n === originals[index]!.n);
}

/* Whether some part of a stand-in stands in the tree without the rest of it, so its chip cannot be put back. */
function holdsPartOfChip(node: MarkdownNode, chips: CoveredText['chips'], pattern: RegExp): boolean {
    return (
        Object.values(node).some((value) => typeof value === 'string' && [...value.replace(pattern, '')].some((char) => chips.has(char))) ||
        (node.children?.some((child) => holdsPartOfChip(child, chips, pattern)) ?? false)
    );
}

/* The text of a node cut into its chips and the text around them. */
function chipNodes(node: MarkdownNode, chips: CoveredText['chips'], pattern: RegExp): MarkdownNode[] {
    const text = node.value ?? '';
    const parts: MarkdownNode[] = [];
    let cursor = 0;

    for (const match of text.matchAll(pattern)) {
        const chip = chips.get(match[0][0]!)!;

        if (cursor < match.index) {
            parts.push({ type: 'text', value: text.slice(cursor, match.index) });
        }

        parts.push({ type: 'text', value: chip.text, data: { hName: CHIP_TAG, hProperties: { dataChip: chip.kind, dataValue: chip.value } } });
        cursor = match.index + match[0].length;
    }

    if (cursor === 0) {
        return [node];
    }

    if (cursor < text.length) {
        parts.push({ type: 'text', value: text.slice(cursor) });
    }

    return parts;
}

function uncover(parent: MarkdownNode, chips: CoveredText['chips'], pattern: RegExp): void {
    parent.children = parent.children?.flatMap((node) => {
        if (node.type === 'text') {
            return chipNodes(node, chips, pattern);
        }

        // Code holds characters and no chip.
        for (const [key, value] of Object.entries(node)) {
            if (typeof value === 'string') {
                Object.assign(node, { [key]: value.replace(pattern, (standIn) => chips.get(standIn[0]!)!.text) });
            }
        }

        uncover(node, chips, pattern);

        return [node];
    });
}

/*
 * Draws the chips of a sent message where the composer drew them: found in the text as it was typed,
 * before Markdown turns `&#50;` into `2` or takes the `*` out of a name. The labels of files become
 * chips here as well, before the text nodes lose the source offsets `remarkImageChips` reads.
 *
 * A message whose links, tables or pills would change with its names covered is parsed as it was typed, and
 * `rehypeChips` finds its references in what Markdown left. It may show another view, but never loses text.
 */
export function remarkSourceChips(this: Processor, options: SourceChipOptions) {
    const parse = this.parser!;
    const markLabels = remarkImageChips(options);
    let source = '';
    let covered: CoveredText | null = null;

    this.parser = (document, file) => {
        source = document;
        covered = coverChips(document, options);

        if (covered === null || covered.pattern === null) {
            return parse(document, file);
        }

        const tree = parse(covered.text, file);
        const typed = MAY_HOLD_KEPT.test(document) ? parse(document, file) : null;

        if (
            (typed === null || takeKept(tree as MarkdownNode, typed as MarkdownNode)) &&
            !holdsPartOfChip(tree as MarkdownNode, covered.chips, covered.pattern) &&
            samePills(covered.text, document, options)
        ) {
            source = covered.text;

            return tree;
        }

        covered = null;

        return typed ?? parse(document, file);
    };

    return (tree: MarkdownNode, file: { data: object }) => {
        markLabels(tree, { value: source });

        if (covered === null) {
            return;
        }

        Object.assign(file.data, { hasReferences: true } satisfies ChipNotes);

        if (covered.pattern !== null) {
            uncover(tree, covered.chips, covered.pattern);
        }
    };
}
