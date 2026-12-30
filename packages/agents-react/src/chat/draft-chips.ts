import { chipRanges, withNamedChips, type ChipRange, type ReferenceToken, type TextRange } from './mentions';

/* What a person picked in a draft, under the names the text spells it by. */
interface DraftPicks {
    mentions: string[];
    skills: string[];
    references: readonly ReferenceToken[];
}

/* The parts of a draft that hold no token: what they spell is code, belongs to a file or was quoted, whatever a name happens to be. */
export interface TakenRanges {
    code: readonly TextRange[];
    images: readonly TextRange[];
    quotes: readonly TextRange[];
}

/* Where a draft draws its chips, in text order; the editor and a join both ask here, so they find the same ones. */
export function draftChipRanges(text: string, { mentions, skills, references }: DraftPicks, { code, images, quotes }: TakenRanges): ChipRange[] {
    const taken = [...code, ...images, ...quotes];

    return withNamedChips(text, chipRanges(text, mentions, skills, taken, references), taken);
}
