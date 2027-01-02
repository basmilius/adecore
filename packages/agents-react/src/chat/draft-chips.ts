import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { validImageRefs, type ImageRef } from './image-refs';
import { codeRangesIn, composerMarkdown } from './label-pills';
import { chipRanges, withNamedChips, type ChipRange, type ReferenceToken, type TextRange } from './mentions';

/* What a person picked in a draft, under the names the text spells it by. */
interface DraftPicks {
    mentions: string[];
    skills: string[];
    references: readonly ReferenceToken[];
}

/* The parts of a draft that hold no token: what they spell is code, belongs to a file or was quoted, whatever a name happens to be. */
interface TakenRanges {
    code: readonly TextRange[];
    images: readonly TextRange[];
    quotes: readonly TextRange[];
}

/* Where a draft draws its chips, in text order, for an editor that already holds what is taken. */
export function draftChipRanges(text: string, { mentions, skills, references }: DraftPicks, { code, images, quotes }: TakenRanges): ChipRange[] {
    const taken = [...code, ...images, ...quotes];

    return withNamedChips(text, chipRanges(text, mentions, skills, taken, references), taken);
}

/* A draft as far as its chips go. */
export interface ChipDraft {
    text: string;
    mentions: string[];
    skills: string[];
    attachments?: readonly ChatAttachmentUpload[];
    imageRefs?: readonly ImageRef[];
    quotes?: readonly TextRange[];
}

/*
 * The chips the editor draws in a draft, found without one: a send and a join ask here what a person sees.
 * With an `end` no name reads on past it, while code is still what the whole text makes it.
 */
export function shownChips(draft: ChipDraft, references: readonly ReferenceToken[], end = draft.text.length): ChipRange[] {
    const { text, mentions, skills, attachments = [], imageRefs = [], quotes = [] } = draft;
    const code = codeRangesIn(composerMarkdown.parse(text));

    return draftChipRanges(text.slice(0, end), { mentions, skills, references }, { code, images: validImageRefs(text, imageRefs, attachments), quotes });
}
