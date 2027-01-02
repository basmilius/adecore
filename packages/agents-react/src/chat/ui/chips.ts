/* An `@file`, `$skill` or `#reference` token drawn as a pill: the tone says which it is, the shape
   says where it is drawn. */

export const MENTION_TONE = 'bg-accent-soft text-accent shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--accent)_25%,transparent)]';

/* A skill is the same token shape as a file mention, in its own hue. */
export const SKILL_TONE = 'bg-skill-soft text-skill shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--skill)_25%,transparent)]';

/* A `#` to a view, node or chat is neutral, so it never reads as a file or a skill. */
export const REFERENCE_TONE = 'bg-text/8 text-text shadow-[inset_0_0_0_1px_var(--border-strong)]';

/* A `#` whose view or node is no longer in the project. */
export const REFERENCE_GONE_TONE = 'bg-text/4 text-text-faint shadow-[inset_0_0_0_1px_var(--border)]';

/* The pill in the composer's editor, around the token's own characters: the editor places the caret
   from what it drew, so padding is safe, and a chip that wraps keeps it on every fragment. */
export const CHIP_IN_EDITOR = 'box-decoration-clone rounded-md px-1 py-0.5';

/* A picked or named token in a message or a reply, a shade smaller than the text around it. Inline like
   the editor's pill, so its name sits on the baseline of the sentence, and a selection copies it on the
   same line as the words around it, where a flex box would put it on lines of its own. */
export const TOKEN_IN_MESSAGE = 'box-decoration-clone rounded-md px-1.5 py-0.5 text-xs font-medium';

/* The mark in place of the sigil, a 14px icon. Inline, since the base styles make an svg a block of its
   own. Its middle goes on the middle of the name's capitals, where a mark reads as centered; the middle
   of the x-height `Icon` aligns on sits low next to a capital. */
export const TOKEN_ICON = 'mr-1 inline align-[calc(0.5cap-7px)]!';

/* The same for a box around a 14px mark, which has no baseline but its bottom edge. */
export const TOKEN_ICON_BOX = 'mr-1 inline-block align-[calc(0.5cap-7px)]';

/* The same middle for the 12px mark the composer draws, in a box whose bottom edge is its baseline. */
export const TOKEN_ICON_IN_EDITOR = 'mr-1 inline-block align-[calc(0.5cap-6px)]';

/* The pill of an attached file starts with its thumbnail or the mark of its type, which stands as far from
   the left edge as from the top and bottom: the padding plus half of what the text's own height leaves
   around the mark, 18px of 15px text around 12px in the editor and 17px of 14px text around 14px in a message. */
export const ATTACHMENT_IN_EDITOR = 'box-decoration-clone rounded-md py-0.5 pr-1 pl-1.25';
export const ATTACHMENT_IN_MESSAGE = 'box-decoration-clone rounded-md py-0.5 pr-1.5 pl-0.75 text-xs font-medium';

/* A picture's own small thumbnail in place of the mark, 12px in the editor's pill and 14px in a message's. */
export const IMAGE_CHIP_THUMB = 'rounded-sm object-cover';
export const IMAGE_CHIP_THUMB_IN_EDITOR = 'size-3';
export const IMAGE_CHIP_THUMB_IN_MESSAGE = 'size-3.5';

/* A file's pill while its card in the strip, or another pill of it, is hovered or focused. */
export const IMAGE_CHIP_LIT = 'bg-accent-soft text-accent shadow-[inset_0_0_0_1px_var(--accent)]';

/* A file's thumbnail or card in the strip while it or one of its pills is hovered or focused, in the composer and in a message alike. */
export const ATTACHMENT_LIT = 'outline-2 outline-accent-on-surface';

/* A chip for a file or a link that stands by itself, a shade smaller than the text around it. A flex box,
   so its name truncates beside its icon; a token inside a sentence takes `TOKEN_IN_MESSAGE`. */
export const CHIP_IN_MESSAGE = 'inline-flex h-5 max-w-full items-center gap-1 rounded-md px-1.5 align-[-3px] text-xs/none font-medium';

/* The number of a file on its thumbnail or its card: a square of one size whatever the digit, wide enough for two. */
export const ATTACHMENT_NUMBER = 'grid size-4.5 shrink-0 place-items-center rounded-sm text-xs leading-none font-medium tabular-nums';

/* How often the text names the file, beside its number: as high as the number, and as wide as the count asks. */
export const ATTACHMENT_TIMES = 'grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-sm px-1 text-xs leading-none font-medium tabular-nums';
