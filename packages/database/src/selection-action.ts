import type { Shortcut } from '@adecore/ui';
import type { LucideIcon } from 'lucide-react';
import type { ResultColumn } from './protocol/index.ts';

/* What Copy as writes, and what an app may ask of a selection. */
export type CopyFormat = 'tsv' | 'csv' | 'json' | 'sql' | 'list';

/* A selection written out. */
export interface SelectionText {
    readonly text: string;
    /* How many values are cut off in it: the whole value could not be loaded, or all of them together are too large. */
    readonly previews: number;
}

/* The cells a person selected, as the grid shows them, edits that are not submitted included. */
export interface GridSelection {
    /* The columns the selection covers, in the order drawn. */
    readonly columns: readonly ResultColumn[];
    readonly rowCount: number;
    /* The cells in one of the formats of Copy as, with a value that is only a preview loaded whole where the view can. `maxRows` stops after that many rows. Rejects for `sql` and `list` in a grid without an `sqlTarget`. */
    text(format: CopyFormat, options?: { readonly maxRows?: number }): Promise<SelectionText>;
}

/* Something an app does with a selection, drawn under Copy as and run by its shortcut while the grid has the focus. */
export interface SelectionAction<S> {
    /* Asked for the selection at hand, so it can say how many rows it takes. */
    label(selection: S): string;
    readonly icon?: LucideIcon;
    readonly shortcut?: Shortcut;
    /* `anchor` is the focused cell, or the button that was pressed, for a menu the app opens next to it. When it throws or returns a promise that rejects, the view shows a notice. */
    run(selection: S, anchor: Element): void;
}
