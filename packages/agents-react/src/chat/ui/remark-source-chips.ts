import { attachmentTokenRanges } from '@adecore/agent-contracts';
import type { Processor } from 'unified';
import { draftChipRanges } from '../draft-chips';
import { codeRangesIn, composerMarkdown } from '../label-pills';
import type { ChipRange } from '../mentions';
import { CHIP_TAG, remarkImageChips, type ChipOptions } from './rehype-chips';

export interface SourceChipOptions extends ChipOptions {
    /** How many pictures and other files the labels of the text may name. */
    imageCount: number;
    fileCount: number;
}

interface MarkdownNode {
    type: string;
    value?: string;
    children?: MarkdownNode[];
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
}

// The private use area. Markdown reads one of these as a letter, so nothing in a covered chip is markup.
const FIRST_COVER = 0xe000;
const LAST_COVER = 0xf8ff;
const COVERED = /([\uE000-\uF8FF])\1*/g;

/*
 * The text with every chip the composer drew in it covered by one repeated character, at the same
 * length, so the source offsets Markdown gives still point into the text as it was written. The same
 * chip gets the same character, so a link by reference still finds the name that defines it.
 */
function coverChips(text: string, { mentions = [], skills = [], references = [], imageCount, fileCount }: SourceChipOptions): CoveredText {
    const images = attachmentTokenRanges(text, { images: imageCount, files: fileCount });
    const ranges = draftChipRanges(text, { mentions, skills, references }, { code: codeRangesIn(composerMarkdown.parse(text)), images, quotes: [] });
    const covers = new Map<string, string>();
    const chips = new Map<string, CoveredChip>();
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
                break;
            }

            cover = String.fromCharCode(next);
            next += 1;
            covers.set(key, cover);
            chips.set(cover, { kind: range.kind, value: range.value, text: spelled });
        }

        covered += text.slice(cursor, range.from) + cover.repeat(spelled.length);
        cursor = range.to;
    }

    return { text: covered + text.slice(cursor), chips };
}

function uncoverText(value: string, chips: CoveredText['chips']): string {
    return value.replace(COVERED, (run, cover: string) => chips.get(cover)?.text ?? run);
}

/* The text of a node cut into its chips and the text around them. */
function chipNodes(node: MarkdownNode, chips: CoveredText['chips']): MarkdownNode[] {
    const text = node.value ?? '';
    const parts: MarkdownNode[] = [];
    let cursor = 0;

    for (const match of text.matchAll(COVERED)) {
        const chip = chips.get(match[1]!);

        if (chip === undefined) {
            continue;
        }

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

function uncover(parent: MarkdownNode, chips: CoveredText['chips']): void {
    parent.children = parent.children?.flatMap((node) => {
        if (node.type === 'text') {
            return chipNodes(node, chips);
        }

        // An address, a title or code holds characters and no chip.
        for (const [key, value] of Object.entries(node)) {
            if (typeof value === 'string') {
                Object.assign(node, { [key]: uncoverText(value, chips) });
            }
        }

        uncover(node, chips);

        return [node];
    });
}

/*
 * Draws the chips of a sent message where the composer drew them: found in the text as it was typed,
 * before Markdown turns `&#50;` into `2` or takes the `*` out of a name. The labels of files become
 * chips here as well, before the text nodes lose the source offsets `remarkImageChips` reads.
 */
export function remarkSourceChips(this: Processor, options: SourceChipOptions) {
    const parse = this.parser!;
    const markLabels = remarkImageChips(options);
    let covered: CoveredText = { text: '', chips: new Map() };

    this.parser = (document, file) => {
        covered = coverChips(document, options);

        return parse(covered.text, file);
    };

    return (tree: MarkdownNode) => {
        markLabels(tree, { value: covered.text });

        if (covered.chips.size > 0) {
            uncover(tree, covered.chips);
        }
    };
}
