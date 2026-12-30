import { attachmentTokenRanges } from '@adecore/agent-contracts';
import type { Processor } from 'unified';
import { draftChipRanges } from '../draft-chips';
import { codeRangesIn, composerMarkdown } from '../label-pills';
import type { ChipRange, TextRange } from '../mentions';
import { CHIP_TAG, remarkImageChips, type ChipNotes, type ChipOptions } from './rehype-chips';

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
    ranges: readonly TextRange[];

    /** What each stand-in character covers. */
    chips: ReadonlyMap<string, CoveredChip>;

    /** Finds any stand-in whole. */
    pattern: RegExp;
}

// The private use area. Markdown reads one of these as a letter, so nothing in a covered chip is markup.
const FIRST_COVER = 0xe000;
const LAST_COVER = 0xf8ff;

/*
 * The text with every file, skill and reference the composer drew in it covered by one repeated character,
 * at the same length, so the source offsets Markdown gives still point into the text as it was written.
 * A model or an account is left to `rehypeChips`, since the composer takes the Markdown right behind one
 * into its id. Null without a character left to cover with.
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

    return { text: covered + text.slice(cursor), ranges, chips, pattern: new RegExp(patterns.join('|'), 'g') };
}

function elementsOf(node: MarkdownNode): MarkdownNode[] {
    return node.children?.flatMap((child) => (child.type === 'text' ? [] : [child, ...elementsOf(child)])) ?? [];
}

function hasPosition(node: MarkdownNode): boolean {
    return node.position?.start.offset !== undefined && node.position.end.offset !== undefined;
}

function isSame(node: MarkdownNode, typed: MarkdownNode): boolean {
    return node.type === typed.type && node.position!.start.offset === typed.position!.start.offset && node.position!.end.offset === typed.position!.end.offset;
}

/*
 * Whether covering the names took out the markup inside a name and changed nothing else: every element of
 * the covered tree stands in the tree of the text as it was typed, and the other way around, except for one
 * inside a covered name. An element without a position, which Markdown gives a bare address behind an open
 * `[`, cannot be held to that. The elements then take their addresses and names from the typed text.
 */
function takesOnlyMarkupInNames(tree: MarkdownNode, typed: MarkdownNode, ranges: readonly TextRange[]): boolean {
    const elements = elementsOf(tree);
    const originals = elementsOf(typed);

    if (![...elements, ...originals].every(hasPosition)) {
        return false;
    }

    const isInName = ({ position }: MarkdownNode): boolean => ranges.some(({ from, to }) => from <= position!.start.offset! && position!.end.offset! <= to);
    let next = 0;

    for (const original of originals) {
        const node = elements[next];

        if (node !== undefined && isSame(node, original)) {
            // The text of a tag is drawn as text, so the chips in it stay covered until they are put back.
            const { children: _children, position: _position, value: _value, ...words } = original;
            Object.assign(node, words);
            next += 1;
        } else if (!isInName(original)) {
            return false;
        }
    }

    return next === elements.length;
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
 * Where covering changes more than the markup inside a name, the text is parsed as it was typed and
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

        const typed = parse(document, file);

        if (covered === null || covered.ranges.length === 0) {
            return typed;
        }

        const tree = parse(covered.text, file);

        if (!takesOnlyMarkupInNames(tree as MarkdownNode, typed as MarkdownNode, covered.ranges)) {
            covered = null;

            return typed;
        }

        source = covered.text;

        return tree;
    };

    return (tree: MarkdownNode, file: { data: object }) => {
        markLabels(tree, { value: source });

        if (covered === null) {
            return;
        }

        Object.assign(file.data, { hasReferences: true } satisfies ChipNotes);

        if (covered.ranges.length > 0) {
            uncover(tree, covered.chips, covered.pattern);
        }
    };
}
