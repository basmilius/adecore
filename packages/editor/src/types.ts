import type { EditorCommand, FoldRole, TextPlaceKind, UnwrapKind, WhitespaceCleanupOptions } from '@adecore/editor-core';
import type { KeyChord, Keymap } from './keymap-table.ts';

export type { EditorCommand, FoldRole };

/* What a cleanup before a save does; everything is off unless set, except that the lines with a caret keep their trailing whitespace. */
export type EditorWhitespaceCleanup = WhitespaceCleanupOptions;

export type EditorFoldOutline = 'off' | 'hover' | 'always';

/* The commands that fold or change how the text is drawn, which the view answers since it knows where the ranges are. */
export type EditorViewCommand =
    | 'collapseRegion'
    | 'expandRegion'
    | 'collapseAllRegions'
    | 'expandAllRegions'
    | 'collapseRegionRecursively'
    | 'expandRegionRecursively'
    | 'foldSelection'
    | 'collapseDocComments'
    | 'expandDocComments'
    | 'expandAllToLevel1'
    | 'expandAllToLevel2'
    | 'expandAllToLevel3'
    | 'expandAllToLevel4'
    | 'expandAllToLevel5'
    | 'toggleColumnMode'
    | 'increaseFontSize'
    | 'decreaseFontSize'
    | 'resetFontSize'
    | 'methodUp'
    | 'methodDown'
    | 'nextChange'
    | 'previousChange'
    | 'pasteAsPlainText';

/* How far a person may zoom the text, and whether the wheel does. */
export interface EditorZoom {
    /* In pixels; 12 by default, and never less. */
    readonly min?: number;
    /* In pixels; 90 by default. */
    readonly max?: number;
    /* Ctrl with the wheel (Cmd on macOS), or a pinch, zooms; on unless false. */
    readonly wheel?: boolean;
}

export type EditorRunCommand = EditorCommand | EditorViewCommand;

/* Lines to fold, zero-based. */
export interface EditorFoldRange {
    readonly startLine: number;
    readonly endLine: number;
}

/* What a host keeps of an editor's folds to open the file again as it was left. */
export interface EditorFolds {
    /* The ranges that are folded, the ones made of a selection included. */
    readonly collapsed: readonly EditorFoldRange[];
    /* The ranges made of a selection, folded or not. */
    readonly custom: readonly EditorFoldRange[];
}

/* The line at the top of a view. */
export interface EditorTopLine {
    /* One-based, as the caret's line is. */
    readonly line: number;
    /* In pixels, how far the view is scrolled past the start of the line; negative while a row of the host above the line is still in view. */
    readonly offset: number;
}

/* Where a person left an editor, in the shape the options of the same names open it there again. */
export interface EditorViewState {
    readonly scrollTop: number;

    /* Absent at the top of the file, and from an editor that knows only pixels. */
    readonly top?: EditorTopLine;

    /* One-based, the line of the primary caret. */
    readonly line: number;
    /* One-based, where on that line. */
    readonly column: number;
    readonly folds: EditorFolds;
}

/* A Shiki theme id, the one the viewer draws the same file in. */
export type EditorTheme = string;

export interface EditorOptions {
    /* More host shortcuts for this mount, on top of the engine's handBack chords. A function is asked on every key press. */
    readonly handBack?: readonly KeyChord[] | (() => readonly KeyChord[]);
    readonly text: string;
    /* A Shiki language id. Without one, or with one Shiki does not know, it is plain text. */
    readonly language?: string;
    /* The file's path, absolute or only a name. A language service reads the dialect off its extension, a `.tsx` from a `.ts`. */
    readonly path?: string;
    readonly theme: EditorTheme;
    readonly readOnly?: boolean;
    /* What a person is told on typing into a read-only editor. */
    readonly readOnlyReason?: string;
    readonly wrap?: boolean;
    /* The width of a tab stop, and whether Tab inserts spaces; 4 and spaces without them. */
    readonly indentation?: EditorIndentation;
    /* What it does as a person types; whatever is left out is on, except the camel humps. */
    readonly smartKeys?: Partial<EditorSmartKeys>;
    /* A line at each indentation level, the one of the scope around the caret stronger; on unless false. */
    readonly guides?: boolean;
    /*
     * The text is a fragment of a file, such as the hunks of a diff, so whatever the editor would read from the whole
     * text is wrong: no bracket marks, guides, folds or sticky blocks, and no blocks for the breadcrumb until the host
     * sets them. A setter turns one back on. Off unless true.
     */
    readonly partial?: boolean;
    /* The headers of the blocks scrolled out of sight stay pinned on top; on unless false. */
    readonly stickyScroll?: boolean;
    /* Spaces drawn as dots and tabs as arrows; off unless true. */
    readonly whitespace?: boolean;
    /* The column to draw a line at, such as the `max_line_length` of a project; none by default. */
    readonly rightMargin?: number | null;
    /* When the arrow that folds a block shows in the gutter; on hover by default. */
    readonly foldOutline?: EditorFoldOutline;
    /* False disables automatic and selection folds, including fold commands. */
    readonly folding?: boolean;
    /* What the editor says to a person itself, in the host's words. */
    readonly messages?: Partial<EditorMessages>;
    /* The accessible name of the editor, such as "Commit message", in the host's language; `Code editor` without one. */
    readonly label?: string;
    /* The folds a host kept when the file was last open. */
    readonly folds?: EditorFolds;
    /* Without remembered folds, the folds of these roles fold, as they do the first time a file opens, and again as a language server names more of them. */
    readonly foldDefaults?: readonly FoldRole[];
    /* One-based, the line the cursor opens on. */
    readonly line?: number;
    /* One-based, where on that line. */
    readonly column?: number;
    /* In pixels, where the view opens; without it or `top` the cursor's line is brought into view. */
    readonly scrollTop?: number;
    /* The line the view opens on, over `scrollTop`. Until a scroll or an edit it stays there while rows, folds and wrapping arrive around it. */
    readonly top?: EditorTopLine;
    /* The words that mark a TODO comment, matched as whole words in any case; `DEFAULT_TODO_WORDS` without them, and none drawn with an empty list. */
    readonly todoWords?: readonly string[];
    /* In pixels, a size a person zoomed to that the host kept; without it the code has the page's `--code-font-size`. */
    readonly fontSize?: number;
    readonly zoom?: EditorZoom;
}

export interface EditorMessages {
    /* Select next occurrence went past the last one. */
    readonly noMoreOccurrences: string;
    /* The name of a gutter control that folds a block; `{start}` and `{end}` are the one-based first and last line. `Fold lines {start} to {end}` without one. */
    readonly fold: string;
    /* The same for the control that unfolds it; `Unfold lines {start} to {end}` without one. */
    readonly unfold: string;
}

/* The list a host opens beside the text that the keyboard picks from, such as suggestions, as the input points at it for assistive technology. */
export interface EditorInputPopup {
    /* The id of the element that holds the options. */
    readonly controls: string;
    /* The id of the option that Enter takes; none while the list has no active option. */
    readonly activeDescendant?: string;
}

/* What the editor does by itself as a person types. Every one is on, except the camel humps. */
export interface EditorSmartKeys {
    /* A typed bracket brings its closer, and typing the closer goes over it. */
    readonly autoPairBrackets: boolean;
    readonly autoPairQuotes: boolean;
    /* A bracket or quote typed over a selection wraps it. */
    readonly surroundSelection: boolean;
    /* Tab steps over a closer the editor added. */
    readonly tabOutOfClosers: boolean;
    /* Enter works out the indentation of the new line, continues comments and closes braces. */
    readonly smartIndentOnEnter: boolean;
    /* A pasted block moves to the indentation of the line it lands on. */
    readonly indentOnPaste: boolean;
    /* A `;` typed inside a call goes to the end of the statement. */
    readonly smartSemicolon: boolean;
    /* In PHP a `-` typed after a variable, a member or a `)` or `]` becomes `->`. */
    readonly smartArrow: boolean;
    /* In JavaScript and TypeScript a `${` typed in a quoted string makes it a template literal. */
    readonly templateLiterals: boolean;
    /* Moving by word also stops inside `camelCase` and `snake_case` words. Off. */
    readonly camelHumps: boolean;
}

/* The range of a symbol and the kind of body it has. */
export interface EditorFoldSymbol {
    readonly range: EditorRange;
    /* `value` is a variable or property, which has a function body when its initializer is a function. */
    readonly body: 'function' | 'method' | 'class' | 'value';
}

/* A range a server folds; with characters, a collapsed fold hides from `startCharacter` on its first line up to `endCharacter` on its last, as LSP says. */
export interface EditorFoldRangeHint extends EditorFoldRange {
    readonly kind?: string;
    readonly startCharacter?: number;
    readonly endCharacter?: number;
}

export interface EditorFoldHints {
    readonly symbols?: readonly EditorFoldSymbol[];
    readonly ranges?: readonly EditorFoldRangeHint[];
}

/* A part of the document with a header line, such as a function, a class or a method. */
export interface EditorBlock {
    /* One-based, the line its header is on. */
    readonly startLine: number;
    /* One-based, the last line, inclusive. */
    readonly endLine: number;
    /* What a breadcrumb calls it; without one the header's own text stands in. */
    readonly name?: string;
    /* A hint for the icon beside the name, such as `function`, `class` or `method`. */
    readonly kind?: string;
}

export type EditorChangeKind = 'added' | 'modified' | 'deleted';

/* A stretch of lines that differs from the version the host compares against, drawn in the gutter and in the scroll track. */
export interface EditorChangeMark {
    readonly kind: EditorChangeKind;
    /* One-based. For `deleted` the line the removed lines were above, which is where the mark sits. */
    readonly startLine: number;
    /* One-based and inclusive; the same as `startLine` for `deleted`. */
    readonly endLine: number;
}

/*
 * A color for what an agent did: the name of a custom property of the page (`--agent-1`, see
 * `AGENT_COLORS`), which follows the theme, or any CSS color.
 */
export type EditorMarkColor = string;

/*
 * A run of lines drawn as a bar in the gutter, three pixels wide beside the line numbers where the change
 * marks are. Where a line has both, the bar stands in the place of the change mark, which the scroll
 * track still shows. It follows its text through edits until the host sets the marks again.
 */
export interface EditorAttributionMark {
    /* What `onAttributionHover` says when the pointer is on the bar. */
    readonly id: string;
    /* One-based, as for the change marks. */
    readonly startLine: number;
    /* One-based and inclusive; a line past the end is the last one. */
    readonly endLine: number;
    readonly color: EditorMarkColor;
}

/* An agent's caret with its name, drawn above the text where it is writing; the editor's own caret and selection never move for it. */
export interface EditorRemoteCursor {
    readonly id: string;
    /* A line past the end is the last one, a character past the end of its line is the end of it. */
    readonly position: EditorPosition;
    readonly name: string;
    readonly color: EditorMarkColor;
}

/* Lines tinted behind the text, such as the lines an agent changed in a review. */
export interface EditorLineHighlight {
    /* One-based and inclusive, as for the change marks. */
    readonly startLine: number;
    readonly endLine: number;
    /* The tint is this color at a low alpha, so the code keeps its colors on it in either theme. */
    readonly color: EditorMarkColor;
    /* A color the rows and their gutter are filled with as it stands, instead of the low alpha tint of `color`, which keeps naming the sign's color. A custom property name or any CSS color. */
    readonly fill?: EditorMarkColor;
    /* A character in the gutter of each line, such as `+`, in the same color. */
    readonly sign?: string;
    /*
     * Draws the gutter of each line as a review does: the cell tinted in `color`, the number in a readable
     * shade of it and a bar of whole pixels along the left edge, solid or striped, continuous over
     * consecutive lines. It takes the place of the change mark on those lines.
     */
    readonly bar?: 'solid' | 'hatched';
    /* Per line from `startLine`, UTF-16 character ranges with a stronger tint; they follow their text through edits. */
    readonly emphasis?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}

/* How `renderCode` draws lines that are not part of the document. */
export interface EditorCodeBlockOptions {
    /* Prepared in the source document's grammar state. Omit to tokenize here; null draws plain text. */
    readonly tokens?: ReadonlyArray<readonly LineToken[]> | null;
    /* One-based number of the first line, shown in the gutter column; without it the lines have none. */
    readonly firstLine?: number;
    /* A character in the gutter of each line, such as `-`. */
    readonly sign?: string;
    /* Tints the rows and draws the bar beside them, as a highlight and an attribution mark do for lines of the document. */
    readonly color?: EditorMarkColor;
    /* Per line, the character ranges (UTF-16, end exclusive) drawn with a stronger tint of `color`, such as the words a change replaced. */
    readonly emphasis?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
    /* Draws the text a little faded, as lines that are gone. */
    readonly faded?: boolean;
}

/* A change mark under the pointer, even where an attribution bar takes its place. */
export interface EditorChangeMarkHover {
    readonly mark: EditorChangeMark;
    readonly layer: string;
    /* One-based line under the pointer; a deletion names its boundary line. */
    readonly line: number;
    readonly rect: EditorRect;
}

/* The pointer is on the bar of a run. */
export interface EditorAttributionHover {
    readonly id: string;
    /* The bar on the line under the pointer, in the page's pixels, so a card placed by it is right at any canvas zoom. */
    readonly rect: EditorRect;
}

/* A place in the text as a language server names it: a zero-based line and a UTF-16 character. */
export interface EditorPosition {
    readonly line: number;
    readonly character: number;
}

export interface EditorRange {
    readonly start: EditorPosition;
    readonly end: EditorPosition;
}

/* The range replaced, in the text as it stands after the changes listed before this one, and what takes its place. */
export interface EditorContentChange {
    readonly range: EditorRange;
    readonly text: string;
}

/* What the text at a position is written in, with embedded regions resolved, and whether it is code, a comment or a string. */
export interface EditorTextPlace {
    readonly language: string;
    readonly kind: TextPlaceKind;
}

/* An expression that ends right before a dot. */
export interface EditorPostfixOperand {
    /* The expression, without the whitespace before the dot. */
    readonly range: EditorRange;
    /* Whether it starts a statement; only the widest operand can. */
    readonly statement: boolean;
}

/* What a range can be surrounded with: whole statements, one expression, both or neither. */
export interface EditorSurroundShape {
    /* The range after trimming whitespace, widened past a trailing line comment for statements. */
    readonly range: EditorRange;
    readonly statements: boolean;
    readonly expression: boolean;
}

/* A construct around a position that can be unwrapped or removed. */
export interface EditorUnwrapTarget {
    readonly kind: UnwrapKind;
    /* The whole construct, for a preview. */
    readonly range: EditorRange;
    /* Small edits in the coordinates of the text before them, which `applyEdits` takes as they are. */
    readonly edits: readonly EditorContentChange[];
}

/* What a copy or cut put on the clipboard. */
export interface EditorCopy {
    readonly text: string;
    /* A copy of bare carets takes their lines, which paste back above the lines of bare carets. */
    readonly wholeLines: boolean;
    readonly cut: boolean;
}

export interface EditorPasteOptions {
    /* Pastes above the lines of bare carets, as the paste of a copy of bare carets does; by default when the text is the last such copy. */
    readonly wholeLines?: boolean;
    /* False leaves the indentation of the text alone; the editor's indent on paste setting otherwise. */
    readonly reindent?: boolean;
}

export interface EditorSetTextOptions {
    /*
     * Takes no undo step and drops the history, so undo never goes back past this text, for a text read
     * from disk. Otherwise the text is one undo step, as for a change made elsewhere to the same text.
     */
    readonly clearHistory?: boolean;
}

export interface EditorApplyEditsOptions {
    readonly mapSelections?: (range: EditorRange) => EditorRange;
    readonly mergeUndo?: boolean;
}

export interface EditorTextChange {
    /* In order, so a language server can follow them one by one. */
    readonly changes: readonly EditorContentChange[];
    /* A person typing, one of the editor's own commands such as undo, or a change from outside. */
    readonly source: 'input' | 'command' | 'external';
    /* Set when a person's typing made the change though it ran as a command, as Enter does; every change from the keyboard has source `input` without it. */
    readonly typed?: boolean;
}

export type EditorMarkerSeverity = 'error' | 'warning' | 'info' | 'hint';

/* A range the host wants drawn as a problem: a squiggle in the text, a tick in the scroll track. It follows its text through edits until the host sets the markers again. */
export interface EditorMarker {
    readonly range: EditorRange;
    readonly severity: EditorMarkerSeverity;
    /* Drawn faded, for code nothing uses. */
    readonly unnecessary?: boolean;
    /* Drawn struck through. */
    readonly deprecated?: boolean;
    /* What the tick of this problem in the scroll track says when the pointer rests on it, and a press on the tick goes to the problem. */
    readonly message?: string;
}

/* The kind of use a highlighted name has at the caret. */
export type EditorHighlightKind = 'text' | 'read' | 'write';

export interface EditorHighlight {
    readonly range: EditorRange;
    readonly kind: EditorHighlightKind;
}

/* A box on the screen, in the page's pixels, so a popup placed by it is right on a canvas at any zoom. */
export interface EditorRect {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

/* The pointer rests on a character of the text. */
export interface EditorHover {
    readonly position: EditorPosition;
    readonly rect: EditorRect;
}

/* A press of the primary button on a character of the text. */
export interface EditorClick {
    readonly position: EditorPosition;
    /* Cmd on macOS, Ctrl elsewhere. */
    readonly mod: boolean;
    readonly alt: boolean;
    readonly shift: boolean;
}

/* Returns true when the click was taken; the editor then leaves the caret and the selection where they are. */
export type EditorClickHandler = (click: EditorClick) => boolean;

/* A request for the context menu, by the secondary button or its key, which the editor does not answer itself. */
export interface EditorContextMenu {
    /* The character under the pointer, or the end of the line it is past. */
    readonly position: EditorPosition;
    /* Whether it lies in the selection, so the host knows whether to leave the selection alone. */
    readonly inSelection: boolean;
    /* In the page's pixels. */
    readonly x: number;
    readonly y: number;
}

/* A row of the host's own DOM under a line of the text, such as the references of a name. It is not part of the document. */
export interface EditorWidget {
    readonly id: string;
    /* Zero-based; the widget sits next to this line and stays there only as long as its owner does not set its widgets again. */
    readonly line: number;
    /* Under the line by default; `above` puts the row over it, which a row at the top of the file needs. */
    readonly placement?: 'above' | 'below';
    /* The height the row has until it has been measured. */
    readonly height?: number;
    /* Uses height as exact pixels and never measures the row. */
    readonly fixed?: boolean;
    /* Fills the element the row is drawn in, which the editor makes again whenever the row scrolls back into view. */
    render(container: HTMLElement): void;
}

/*
 * Lines of the text drawn as a row of the host's own DOM instead, such as a documentation comment drawn
 * as formatted text. The lines stay in the document: copying, searching and the undo history see them as
 * they are, and the row is as tall as its content. Put the caret on one of the lines, or fold them,
 * and the editor draws the text again; it is for the host to take the row away at that moment when it
 * wants the lines edited.
 */
export interface EditorReplacement {
    readonly id: string;
    /* Zero-based and inclusive; the row follows its lines through edits until its owner sets its replacements again. */
    readonly startLine: number;
    readonly endLine: number;
    /* The height the row has until it has been measured. */
    readonly height?: number;
    /* What assistive technology calls the row. */
    readonly label?: string;
    /* Whether the caret may stop in the row's lines when it moves up or down. Without it a vertical move steps over the row. */
    readonly enterable?: boolean;
    /* The editor is about to scroll to a place inside the row's lines. The host shows the lines itself here, so the target is where the person will see it. */
    onReveal?(): void;
    /* Fills the element the row is drawn in, which the editor makes again whenever the row scrolls back into view. */
    render(container: HTMLElement): void;
}

/*
 * The host's own DOM after the last character of a line of the text, such as the buttons of a change
 * under review. It is not part of the document and not part of the row, so it takes no height and
 * moves nothing.
 */
export interface EditorLineAction {
    readonly id: string;
    /* Zero-based; the action stays on its line through edits until its owner sets its actions again. */
    readonly line: number;
    /* Fills the element once; it is kept for as long as the action is. What it returns runs once, when the element is taken away. */
    render(container: HTMLElement): (() => void) | void;
}

/* One thing a code vision row says, such as how many times a declaration is used. */
export interface EditorCodeVisionEntry {
    readonly id: string;
    readonly text: string;
    /* A person for one author, several for more. */
    readonly icon?: 'user' | 'users';
    /* The entry was pressed; `anchor` is where it stands, in the page's pixels, for what opens beside it. */
    activate(anchor: EditorRect): void;
}

/*
 * A quiet row above a declaration, in the declaration's indentation and one code line high. A row with
 * no entries yet still holds its height, so the text does not move when they arrive.
 */
export interface EditorCodeVision {
    readonly id: string;
    /* Zero-based line of the declaration; the row sits above it and follows it through edits until the host sets the rows again. */
    readonly line: number;
    readonly entries: readonly EditorCodeVisionEntry[];
}

/* Returns true when the key was taken; the editor then prevents its default and does nothing else with it. */
export type EditorKeyHandler = (event: KeyboardEvent) => boolean;

/*
 * The ranges a language server knows around each position asked, the smallest first and each larger than
 * the one before; null when it has none to give, which sends Extend Selection to the editor's own rule.
 */
export type EditorSelectionRanges = (positions: readonly EditorPosition[]) => Promise<readonly (readonly EditorRange[])[] | null>;

/* A range of text the language servers classified, by the TextMate scopes the editor's theme colors it by. */
export interface EditorSemanticToken {
    readonly line: number;
    readonly character: number;
    readonly length: number;
    /* Outermost first, as a grammar would have reported them. */
    readonly scopes: readonly string[];
    /* Colors only the stretches of text the grammar classed as this kind, such as a server's SQL tokens inside a string. */
    readonly within?: LineTokenKind;
}

/* How a theme draws a piece of code. The font style is Shiki's flags: 1 italic, 2 bold, 4 underline, 8 strikethrough. */
export interface ScopeStyle {
    readonly color: string;
    readonly fontStyle: number;
}

/* What the current theme draws a scope stack in, or undefined where it says nothing and the grammar's color stays. */
export type ScopeColors = (scopes: readonly string[]) => ScopeStyle | undefined;

/* The scope colors of a theme, or null when there is none. May load the theme, so it is async. */
export type ScopeColorSource = (theme: EditorTheme) => Promise<ScopeColors | null>;

/* Text drawn between two characters of a line, such as the type of a variable or the name of a parameter. It is not part of the document. */
export interface EditorInlayHint {
    readonly position: EditorPosition;
    readonly label: string;
    /* Names the hint in `onInlayHover` and `onInlayClick`; without one `hint-<index>`, or `<owner>:hint-<index>` for an owner other than the default. */
    readonly id?: string;
    /* The label cut into pieces that the pointer tells apart; they add up to `label`. */
    readonly parts?: readonly string[];
    /* A gap of 4 pixels that keeps the pill off the character before it or the one after it. */
    readonly paddingLeft?: boolean;
    readonly paddingRight?: boolean;
    /* A square of this CSS color in place of the label, such as the color a literal stands for; the label is then what assistive technology reads. */
    readonly swatch?: string;
}

/* A hint, or one part of its label, under the pointer. */
export interface EditorInlayTarget {
    readonly id: string;
    /* The index into `parts`, or null for a hint without parts or the padding of one. */
    readonly part: number | null;
    /* The hint or part, in screen coordinates. */
    readonly rect: EditorRect;
}

/* A press of the primary button on a hint. */
export interface EditorInlayClick {
    readonly id: string;
    readonly part: number | null;
    /* Cmd on macOS, Ctrl elsewhere. */
    readonly mod: boolean;
    readonly alt: boolean;
    readonly shift: boolean;
    /* 2 for a second press on the same hint within half a second. */
    readonly clicks: 1 | 2;
    /* A finger, which has no hover; a press then stands in for it. */
    readonly touch: boolean;
}

/* Returns true when the press was taken; the editor then leaves the caret and the selection where they are. */
export type EditorInlayClickHandler = (click: EditorInlayClick) => boolean;

/*
 * A suggestion drawn after the caret in the editor's ghost color, which is not part of the document. It
 * may span lines. Any edit of the text takes it away, so the host sets it again for the text it was made for.
 */
export interface EditorGhostText {
    /* Where the suggestion would be inserted; the caret stays in front of it. */
    readonly position: EditorPosition;
    readonly text: string;
    /* Fills the element drawn after the end of the first line's text, such as the keys that take the suggestion. What it returns runs once, when that element is taken away. */
    readonly accessory?: (container: HTMLElement) => (() => void) | void;
}

/* A button in the gutter on one line, such as the lightbulb that offers code actions. */
export interface EditorGutterAction {
    /* Zero-based. */
    readonly line: number;
    readonly label: string;
}

/* The glyphs a gutter marker can have. */
export type EditorGutterIcon = 'sparkles' | 'book-open';

/* A small button in the gutter on one line that the host keeps apart from the code action, such as the mark of a saved inline edit. */
export interface EditorGutterMarker {
    /* What `onGutterMarker` says when it is pressed. */
    readonly id: string;
    /* Zero-based; it stays on this line until the host sets its markers again. */
    readonly line: number;
    readonly label: string;
    /* The glyph; the sparkles without one. */
    readonly icon?: EditorGutterIcon;
    /* Drawn as switched on, for a marker that toggles something. */
    readonly pressed?: boolean;
}

/*
 * How the view follows a caret that was moved from outside. `relative` keeps it in view with a line
 * of margin, `center` always puts the target a third from the top, and `centerDown` and `centerUp` do so
 * only when it is out of view or on the wrong side of that mark, so stepping through results in one
 * direction lands each next one where the eye expects it.
 */
export type EditorReveal = 'relative' | 'center' | 'centerDown' | 'centerUp';

export interface EditorIndentation {
    readonly tabSize: number;
    readonly insertSpaces: boolean;
}

/* Starts the worker a find runs on, which only has to take and answer messages. */
export type EditorSearchWorkerFactory = () => Pick<Worker, 'addEventListener' | 'removeEventListener' | 'postMessage' | 'terminate'>;

/* What a find bar asks the editor; the editor's own matcher reads it. */
export interface EditorFindQuery {
    readonly text: string;
    readonly caseSensitive: boolean;
    readonly wholeWord: boolean;
    readonly regex: boolean;
    /* Only the text that was selected when this turned on is searched, however the selection moves after. */
    readonly inSelection?: boolean;
}

export interface EditorFindState {
    readonly count: number;
    /* Zero-based in the marked cache; null with no match or a current match beyond that cache. */
    readonly current: number | null;
    /* The search is in the selection and nothing was selected. */
    readonly noSelection?: boolean;
    /* More results exist than the marked count. */
    readonly limited?: boolean;
    readonly searching?: boolean;
    readonly failed?: 'invalid' | 'timeout' | 'unavailable' | 'error';
    readonly captureFailed?: 'timeout' | 'unavailable' | 'error';
    readonly replaceFailed?: 'limit' | 'timeout' | 'unavailable' | 'error';
    readonly replaced?: number;
    /* Regex searches in large documents start only on an explicit step. */
    readonly large?: boolean;
}

export interface EditorReplaceOptions {
    /* The replacement takes the case of the text it replaces: `Foo` becomes `Bar`, `FOO` becomes `BAR`. */
    readonly preserveCase?: boolean;
}

/*
 * A range that follows the text through edits. `get` is the range where it is now, or null once an edit
 * touched it: one that replaces text inside it or lands strictly between its ends. Text inserted exactly
 * at an end leaves the text of the range as it was, so the range survives it, moving behind text inserted
 * at its start and staying put for text inserted at its end. A disposed range is null.
 */
export interface EditorTrackedRange {
    get(): EditorRange | null;
    dispose(): void;
}

/* An optional member came after the first release, so an editor from before it still fits. */
export interface Editor {
    getText(): string;
    /*
     * A change from outside, such as a reload after the file changed on disk. It is never reported as a
     * change, and the cursor and the scroll stay put wherever the text around them did.
     */
    setText(text: string, options?: EditorSetTextOptions): void;
    onChange(listener: () => void): () => void;
    /* Every change of the text, `setText` and undo included, with what changed in the positions a language server expects. */
    onTextChange(listener: (change: EditorTextChange) => void): () => void;
    /* An offset past the end, or a character past the end of its line, lands on the end. */
    positionAt(offset: number): EditorPosition;
    offsetAt(position: EditorPosition): number;
    textInRange(range: EditorRange): string;
    /* Mod+S from inside the editor; what happens then is the host's. */
    onSave(listener: () => void): () => void;
    /* The focus left the editor and every widget of its own, such as its suggestions. */
    onBlur(listener: () => void): () => void;
    /* Puts the cursor at the start of a one-based line and scrolls it into view, a third from the top without a `reveal`. */
    revealLine(line: number, reveal?: EditorReveal): void;
    /*
     * Marks every match and moves to the first one from the cursor on; null takes the marks away. The
     * count comes back through `onFind`, and again whenever an edit changes it.
     */
    find(query: EditorFindQuery | null): void;
    findStep(direction: 1 | -1): void;
    /* Replaces the match the find is on, with `$1` and the like expanded for a regular expression, and moves to the next one. Regex returns true when the worker operation starts; false when there is no match or the editor is read only. */
    replace(replacement: string, options?: EditorReplaceOptions): boolean;
    /* The number replaced when the find already holds every match; otherwise it replaces in the background, returns zero and reports through onFind. */
    replaceAll(replacement: string, options?: EditorReplaceOptions): number;
    /* All or nothing, as one undo step. Too many matches or too much output fail through onFind. */
    replaceAllAsync(replacement: string, options?: EditorReplaceOptions): Promise<number>;
    /* What a regular expression replacement writes for the match the find is on, drawn under it while the find is open; null takes it away. */
    setReplacePreview(replacement: string | null, options?: EditorReplaceOptions): void;
    /* Ends the find with a caret on every match, the one the find was on last, and says how many there were. */
    selectFindMatches(): number;
    /* Selects the next match of a query from the cursor, or the one before, going round at the ends, without a find bar. Regex returns true when the worker request starts; literal returns whether a match was selected. */
    findFromCursor(query: EditorFindQuery, direction: 1 | -1): boolean;
    onFind(listener: (state: EditorFindState) => void): () => void;
    /* Takes the marks away and selects the match the find was on, so the cursor is where it stopped. */
    endFind(): void;
    setWrap(wrap: boolean): void;
    setIndentation(indentation: EditorIndentation): void;
    /* Changes what it does as a person types; the keys left out stay as they are. */
    setSmartKeys(keys: Partial<EditorSmartKeys>): void;
    setGuides(guides: boolean): void;
    /* Whether the headers of the blocks that scrolled out of view stay pinned at the top. */
    setStickyScroll?(sticky: boolean): void;
    setWhitespace(whitespace: boolean): void;
    /* The column to draw a line at; null takes it away. */
    setRightMargin(column: number | null): void;
    setFoldOutline(outline: EditorFoldOutline): void;
    /* The words that mark a TODO comment; an empty list draws none. */
    setTodoWords?(words: readonly string[]): void;
    setLabel(label: string): void;
    /* What a language server knows about the folds: the bodies of symbols and the ranges it folds. They follow their text through edits until set again; null forgets them. */
    setFoldHints(hints: EditorFoldHints | null): void;
    /* The places Method Up and Down stop at, such as the names of a language server's symbols. They follow their text through edits until set again; null goes back to the editor's own reading of the structure. */
    setDeclarations?(positions: readonly EditorPosition[] | null): void;
    /* A command that navigates (Method Up and Down, Code Block Start and End) moved the primary caret away from `from`. */
    onNavigate?(listener: (from: EditorPosition) => void): () => void;
    /* Whether the editor has the keyboard focus. */
    hasFocus?(): boolean;
    /* The texts of the other open documents, which Hippie completion takes words from after those of this one; null takes them away. */
    setWordSources?(source: (() => readonly string[]) | null): void;
    /* Told after a copy or cut, with the text it put on the clipboard. */
    onCopy?(listener: (copy: EditorCopy) => void): () => void;
    /* Pastes `text` as a paste from the clipboard does: at every caret, with indent on paste, and refused with its notice when the editor is read-only. False when nothing was pasted. */
    paste?(text: string, options?: EditorPasteOptions): boolean;
    /*
     * Marks that follow their lines through edits until the host sets them again. Every layer (default: the unnamed one)
     * holds its own marks and the editor draws the union, so setting one layer never clears another; an empty list
     * removes the layer. On a line two layers mark, the later one wins, in the order the layers last became non-empty.
     */
    setChangeMarks(marks: readonly EditorChangeMark[], layer?: string): void;
    /*
     * The blocks sticky scroll and the breadcrumb go by. The editor reads them from brackets and
     * indentation until the host has better, such as a language server's symbols; null goes back.
     */
    setBlocks(blocks: readonly EditorBlock[] | null): void;
    /* The named blocks around the caret, outermost first, said again only when they change. */
    onScope(listener: (scope: readonly EditorBlock[]) => void): () => void;
    /* Bars in the gutter for the lines an agent wrote, replacing the ones set before. */
    setAttributionMarks(marks: readonly EditorAttributionMark[]): void;
    /*
     * Carets of agents with their names, replacing the ones set before. Each follows its text through
     * edits until the host sets them again, takes no pointer and sits over the text, with the name above
     * the caret or under it where the view has no room above.
     */
    setRemoteCursors(cursors: readonly EditorRemoteCursor[]): void;
    /* Lines tinted behind the text, replacing the ones set before. They follow their text through edits until set again, and cost one mapping of two offsets per highlight. */
    setLineHighlights(highlights: readonly EditorLineHighlight[]): void;
    /* Source labels for zero-based document lines; a null label hides the number. Null restores document numbering. */
    setLineNumbers(labels: ((line: number) => string | null) | null): void;
    /*
     * A visually hidden sentence for zero-based document lines that assistive technology reads with the line
     * number, such as "Added, new line 12". A line with one hides its drawn number from assistive
     * technology, so the sentence carries the number too. Null removes them.
     */
    setLineLabels(labels: ((line: number) => string | null) | null): void;
    /* Prepared colors for displayed lines. Unknown or null results stay plain; null restores grammar tokenization. Keep the same array while a line is unchanged; call again when results change. */
    setLineTokens(tokens: ((line: number) => readonly LineToken[] | null | undefined) | null): void;
    /*
     * Fills a widget row's element with lines of code that are not in the document, such as the lines an
     * agent removed, in the editor's face and colors for the language, a gutter column as wide as the
     * editor's and a row as high as a line. Call it from `EditorWidget.render`.
     */
    renderCode(container: HTMLElement, text: string, options?: EditorCodeBlockOptions): void;
    /* Null when the pointer leaves or the mark is no longer visible. */
    onChangeMarkHover?(listener: (hover: EditorChangeMarkHover | null) => void): () => void;
    /* The pointer rests on a bar, or null when it left it or the bar is gone. */
    onAttributionHover(listener: (hover: EditorAttributionHover | null) => void): () => void;
    /* Problems to draw, replacing the ones set before. */
    setMarkers(markers: readonly EditorMarker[]): void;
    /* The other uses of the name at the caret, drawn as soft marks until the next edit. */
    setHighlights(highlights: readonly EditorHighlight[]): void;
    /* A range drawn as a link, underlined with the pointer on it, until the host sets another or the text is edited; null takes it away. */
    setLink(range: EditorRange | null): void;
    /* Colors by what the language servers know, over what the grammar made of the text; null takes them away. */
    setSemanticTokens(tokens: readonly EditorSemanticToken[] | null): void;
    /* The hints of one owner (`default` without one), drawn as soft pills in the text, replacing the ones it set before and leaving every other owner's alone. They follow their text through edits until set again; ids are unique across owners. */
    setInlayHints(hints: readonly EditorInlayHint[], owner?: string): void;
    /* The pointer moved onto a hint or one of its parts, or null when it left them. */
    onInlayHover?(listener: (target: EditorInlayTarget | null) => void): () => void;
    /* Handlers see a press of the primary button on a hint before the editor does, the first to take it winning. */
    onInlayClick?(handler: EditorInlayClickHandler): () => void;
    /* Draws a hint or one of its parts as a link, underlined with a pointing hand, until the host sets another or the hints are set again; null takes it away. */
    setInlayLink?(target: { readonly id: string; readonly part: number | null } | null): void;
    /* A suggestion after the caret, replacing the one before; null takes it away. Any change of the text takes it away as well. */
    setGhostText(ghost: EditorGhostText | null): void;
    /* One button in the gutter, replacing the one before; null takes it away. It stays on its line until the host sets it again. */
    setGutterAction(action: EditorGutterAction | null): void;
    /* The button was pressed; the zero-based line it is on. */
    onGutterAction(listener: (line: number) => void): () => void;
    /* The markers of one owner (`default` without one), replacing the ones it set before and leaving every other owner's alone. An empty list takes them away. */
    setGutterMarkers(markers: readonly EditorGutterMarker[], owner?: string): void;
    /* A marker was pressed; its id. */
    onGutterMarker(listener: (id: string) => void): () => void;
    getCaret(): EditorPosition;
    /* In pixels, what `scrollTop` on mounting takes back. */
    getScrollTop(): number;
    /* Where the editor is, for a host that closes it and opens it there again. Asks for no layout, unlike `getScrollTop`: the scroll position is the one last drawn or set. */
    getViewState?(): EditorViewState;
    /* Immediate pixels, canceling an animated scroll and repainting before returning. */
    setScrollTop(top: number): void;
    /* Intrinsic text height of a zero-based line, estimated until drawn; zero for hidden or absent lines. */
    getLineHeight(line: number): number;
    /* The height of one line of text, as the font and the line height setting make it, which a row of the host or a fold never changes. */
    getBaseLineHeight?(): number;
    /* Text heights changed after a measurement, edit, wrap width or font change; excludes widget heights. */
    onLineHeights(listener: () => void): () => void;
    /* All rows in pixels, including the horizontal scrollbar, for a host that grows with its contents. */
    getContentHeight(): number;
    /* Which lines are folded, for `folds` on mounting. */
    getFolds(): EditorFolds;
    /* Folds exactly these lines and opens every other fold, as `folds` does on mounting; a host that hides a stretch for a while keeps `getFolds` to put the folds back. */
    setFolds(folds: EditorFolds): void;
    /* The primary selection, start before end; empty at the caret. */
    getSelection(): EditorRange;
    /* Every selection, the primary one last. */
    getSelections(): EditorRange[];
    getIndentation(): EditorIndentation;
    /* Moves the one caret and scrolls it into view. */
    setCaret(position: EditorPosition, reveal?: EditorReveal): void;
    /* Replaces the selections with one over the range, the caret at its end, and scrolls it into view. */
    setSelection(range: EditorRange, reveal?: EditorReveal): void;
    /* Replaces the selections with these, in the order given: the last is the primary one, as for the newest caret, and is scrolled into view. An empty list changes nothing. */
    setSelections(ranges: readonly EditorRange[], reveal?: EditorReveal): void;
    /* Points the input at a list the host shows, so assistive technology reads its active option while focus stays in the text; null when the list closes. */
    setInputPopup(popup: EditorInputPopup | null): void;
    /* Says a sentence politely to assistive technology without drawing anything. Saying the same sentence again is heard again. */
    announce(message: string): void;
    /* Replaces the sentences the editor says on its own, such as the names of the fold controls. */
    setMessages(messages: Partial<EditorMessages>): void;
    /* The caret moved or the text under it changed. */
    onCaret(listener: (position: EditorPosition) => void): () => void;
    /* The pointer moved onto another character, or null when it left the text. */
    onHover(listener: (hover: EditorHover | null) => void): () => void;
    /* The character cell at a position in screen coordinates, or null where the editor has no layout. */
    rectAt(position: EditorPosition): EditorRect | null;
    /* The lines in view, from the start of the first to the end of the last. */
    getVisibleRange(): EditorRange;
    /* The editor scrolled or changed size, so whatever is placed by `rectAt` is somewhere else. */
    onViewChange(listener: () => void): () => void;
    /*
     * Rows of the host's own DOM next to lines of the text, replacing the ones the same owner set before.
     * Owners never take each other's rows away, so a peek, the review of an agent's change and a conflict
     * can all be up at once. Without an owner the rows are `default`'s. Rows next to the same line stand
     * in the order of their owners' names, and within an owner in the order it gave them, whichever owner
     * set its rows last. An empty list takes the owner's rows away.
     */
    setWidgets(widgets: readonly EditorWidget[], owner?: string): void;
    /*
     * Lines drawn as rows of the host's own DOM, replacing the ones the same owner set before; other
     * owners keep theirs. Where two owners claim the same first line the owner that sorts first keeps
     * it, and a line the person folded draws its fold instead.
     */
    setReplacements?(replacements: readonly EditorReplacement[], owner?: string): void;
    /* The actions of one owner (`default` without one), replacing the ones it set before and leaving every other owner's alone. A line that a fold hides has none. */
    setLineActions(actions: readonly EditorLineAction[], owner?: string): void;
    /* The code vision rows above declarations, replacing the ones set before. Separate from the widgets, which they never displace. */
    setCodeVision(rows: readonly EditorCodeVision[]): void;
    /* Handlers see a press of the primary button before the editor does, the first to take it winning. */
    onClick(handler: EditorClickHandler): () => void;
    /* The context menu was asked for. The editor draws none of its own and does not move the caret. */
    onContextMenu(listener: (menu: EditorContextMenu) => void): () => void;
    /* Handlers see a key before the editor does, the first to take it winning. */
    onKeyDown(handler: EditorKeyHandler): () => void;
    /* Extend Selection grows through these ranges, where the host has them, and Shrink Selection walks back; null returns to the editor's own rule. */
    setSelectionRanges(provider: EditorSelectionRanges | null): void;
    /* Follows a range through every change of the text, `setText` and undo included, until it is disposed. Costs one mapping of two offsets per change. */
    trackRange(range: EditorRange): EditorTrackedRange;
    /* Replaces ranges of the current text at once, as one step of the undo history. `mapSelections` places each selection in the new text, keeping its direction, and redo restores it. `mergeUndo` joins the step before it when the text is exactly as that step left it, so one undo takes both back. */
    applyEdits(edits: readonly EditorContentChange[], options?: EditorApplyEditsOptions): boolean;
    /*
     * Call right before writing the file: cleans up the whitespace as the options say, as one undo step, and
     * marks the text as saved, so `modified` counts from here next time. Call it on every save, with all off too.
     * False when the text did not change.
     */
    cleanUpWhitespace?(options: EditorWhitespaceCleanup): boolean;
    /* Marks the text as saved without a cleanup, such as after a reload from disk. */
    markSaved?(): void;
    setTheme(theme: EditorTheme): void;
    /* Reads the code face off the page again, after the page changed its size, family or ligatures. */
    refreshFont(): void;
    /* Draws the code at a size of its own, kept inside the zoom range in whole pixels; null goes back to the page's size. */
    setFontSize?(size: number | null): void;
    /* The size the code is drawn at, in pixels. */
    getFontSize?(): number;
    /* A person zoomed: the new size in pixels, or null when they went back to the page's size. Not told of `setFontSize`. */
    onFontSizeChange?(listener: (size: number | null) => void): () => void;
    setReadOnly(readOnly: boolean, reason?: string): void;
    /* Whether the editor refuses edits. */
    isReadOnly?(): boolean;
    /* What the text at a position is written in and whether it is code, a comment or a string. */
    placeAt?(position: EditorPosition): EditorTextPlace;
    /* Every expression that ends right before the `.` at `dot`, innermost first. */
    postfixOperands?(dot: EditorPosition): readonly EditorPostfixOperand[];
    /* What a range can be surrounded with; null for a blank range. */
    surroundShape?(range: EditorRange): EditorSurroundShape | null;
    /* What can be unwrapped or removed around a position, innermost first. */
    unwrapTargets?(position: EditorPosition): readonly EditorUnwrapTarget[];
    /* Runs an editing command on every caret, as its key would. False when it changed nothing. */
    runCommand(command: EditorRunCommand): boolean;
    focus(): void;
    dispose(): void;
}

export interface EditorEngine {
    /* The element is sized by its parent; the editor follows it. Import the Adecore theme and editor CSS to color the chrome. */
    mount(element: HTMLElement, options: EditorOptions): Editor;
}

/* One stretch of a colored line. The tokens of a line add up to its length. */
export interface LineToken {
    readonly length: number;
    /* Any CSS color; empty for the editor's own text color. */
    readonly color: string;
    /* Bit flags as Shiki writes them: 1 italic, 2 bold, 4 underline, 8 strikethrough. */
    readonly fontStyle: number;
    /* What the grammar says the stretch is, when it says so; absent for plain code. */
    readonly kind?: LineTokenKind;
}

/* The classes of text a grammar tells apart from code. */
export type LineTokenKind = 'comment' | 'string' | 'regex';

export interface TokenizedLine {
    readonly tokens: readonly LineToken[];
    /* What the next line starts from; only the tokenizer that made it reads it. */
    readonly state: unknown;
}

/*
 * Colors a document line by line. A grammar needs the state the line before it ended in, so an edit recolors from
 * the changed line on, and stops as soon as a line ends in the state it ended in before.
 */
export interface LineTokenizer {
    /* A null state starts the document. */
    tokenizeLine(text: string, state: unknown): TokenizedLine;
    sameState(a: unknown, b: unknown): boolean;
    /* True once, when the grammar was rebuilt and the states handed out before it are void. */
    stale?(): boolean;
    /* Loads missing embedded grammars named by text; true when a load can invalidate earlier states. */
    prepare?(text: string): Promise<boolean>;
}

/* A tokenizer for a language in a theme, or null when there is no grammar for it. May load the grammar, so it is async; `text` is the document, for the embedded languages it names. */
export type TokenizerSource = (language: string | undefined, theme: EditorTheme, text?: string) => Promise<LineTokenizer | null>;

export interface SmartEditorEngineOptions {
    /* One lazy search worker per mounted editor; regex search is unavailable without it. */
    readonly searchWorker?: EditorSearchWorkerFactory;
    /* The key table. A function is asked on every key press, so a rebind reaches the editors that are open. */
    readonly keymap?: Keymap | (() => Keymap);
    readonly tokenizer: TokenizerSource;
    /* Without it semantic tokens are ignored and the grammar's colors stand. */
    readonly scopeColors?: ScopeColorSource;
    /* The app's shortcuts that work from anywhere, a text field included; the editor lets them pass untouched. A function is asked on every key press. */
    readonly handBack?: readonly KeyChord[] | (() => readonly KeyChord[]);
    /* Whether the physical Ctrl and Meta of a shortcut are macOS's. */
    readonly apple?: boolean;
}
