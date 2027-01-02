/* The label drawn for each control character. The boxes are visual: assistive technology reads the raw characters from the input. */
export const BIDI_CONTROLS = {
    '‪': 'LRE',
    '‫': 'RLE',
    '‬': 'PDF',
    '‭': 'LRO',
    '‮': 'RLO',
    '⁦': 'LRI',
    '⁧': 'RLI',
    '⁨': 'FSI',
    '⁩': 'PDI',
    '‎': 'LRM',
    '‏': 'RLM',
    '؜': 'ALM'
} as const;

type BidiControl = keyof typeof BIDI_CONTROLS;

/* Every label is this many columns wide, so the placeholder is a box of fixed size in the grid. */
export const BIDI_COLUMNS = 3;

export const BIDI_PATTERN = /[‪-‮⁦-⁩‎‏؜]/g;

export function isBidiControl(character: string): boolean {
    return character.length === 1 && character in BIDI_CONTROLS;
}

/* Text a person reads but the editor never edits, such as a hint or a suggestion: each control is spelled out in brackets so none reaches the DOM. */
export function visibleBidi(text: string): string {
    return text.replace(BIDI_PATTERN, (character) => `[${BIDI_CONTROLS[character as BidiControl]}]`);
}
