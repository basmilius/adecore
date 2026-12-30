/* What a color on a line says: red went wrong, yellow waits on the person. Everything that went well has none. */
export type LineTone = 'failed' | 'waiting';

export const LINE_TONE: Record<LineTone, string> = { failed: 'text-status-error', waiting: 'text-status-needs-you' };

/* The name a line leads with: an agent, a node, a card. A long one leaves room for the words after it. */
export const LINE_NAME = 'max-w-3/5 shrink-0 truncate font-medium text-text';

/* What follows the first words of a line, quieter than them. */
export const LINE_QUIET = 'min-w-0 truncate text-text-muted dark:text-text-muted/80';

/* The words at the right edge of a line: how it went, or how long it took. */
export const LINE_SIDE = 'shrink-0 text-text-muted tabular-nums dark:text-text-muted/80';

/* What a line opens to, under its words. */
export const LINE_BODY = 'mb-2 ml-6';

/* The ground of output and of a script under a line. */
export const LINE_OUTPUT = 'rounded-lg bg-surface-sunken px-3 py-2 font-mono text-code';

/* Around the lines listed under the line they belong to: they hang on one hairline, under the icon of that line. */
export const LINE_CHILDREN = 'ml-1.75 border-l border-border pl-4';

/* The frame of a card, which holds a result. A message said to the chat is filled instead of framed. */
export const CARD_FRAME = 'overflow-hidden rounded-lg border border-border';
export const CARD_FILL = 'overflow-hidden rounded-lg bg-ui-tile';

/* The first line of a card, with the measures its icon and its chevron share with a line of the thread. */
export const CARD_HEAD = 'group/line flex w-full items-start gap-2 px-3 py-2 text-left text-xs text-text-muted';
