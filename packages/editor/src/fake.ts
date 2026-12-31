import { changedSpan, changedSpans, type DocumentChange, DocumentModel, type EditorSnapshot, type Selection } from '@adecore/editor-core';
import { emit, type Listener, subscribe } from './listeners.ts';
import { mapOffset } from './offsets.ts';
import { placeAt, postfixOperands, surroundShape, unwrapTargets } from './text-queries.ts';
import { mapTrackedRange } from './tracked-range.ts';
import type {
    Editor,
    EditorAttributionHover,
    EditorAttributionMark,
    EditorBlock,
    EditorCodeBlockOptions,
    EditorLineAction,
    EditorReplacement,
    EditorLineHighlight,
    LineToken,
    EditorChangeMark,
    EditorChangeMarkHover,
    EditorCodeVision,
    EditorClick,
    EditorClickHandler,
    EditorContextMenu,
    EditorContentChange,
    EditorEngine,
    EditorFindQuery,
    EditorFindState,
    EditorReplaceOptions,
    EditorGutterAction,
    EditorGutterMarker,
    EditorHighlight,
    EditorHover,
    EditorIndentation,
    EditorGhostText,
    EditorInlayClick,
    EditorInlayClickHandler,
    EditorInlayHint,
    EditorInlayTarget,
    EditorKeyHandler,
    EditorInputPopup,
    EditorMarker,
    EditorMessages,
    EditorOptions,
    EditorPosition,
    EditorPostfixOperand,
    EditorSurroundShape,
    EditorTextPlace,
    EditorUnwrapTarget,
    EditorRemoteCursor,
    EditorRange,
    EditorReveal,
    EditorRect,
    EditorRunCommand,
    EditorSelectionRanges,
    EditorFoldHints,
    EditorFoldOutline,
    EditorFolds,
    EditorSemanticToken,
    EditorSmartKeys,
    EditorApplyEditsOptions,
    EditorSetTextOptions,
    EditorCopy,
    EditorPasteOptions,
    EditorTextChange,
    EditorTrackedRange,
    EditorTheme,
    EditorTopLine,
    EditorWhitespaceCleanup,
    EditorWidget,
    EditorViewState
} from './types.ts';

/* An editor without a DOM, for tests: `type`, `save` and `blur` do what a person would, the rest says what the host asked of it. */
export class FakeEditor implements Editor {
    readonly element: HTMLElement;
    readonly language: string | undefined;
    readonly path: string | undefined;
    readonly column: number | null;
    scrollTop: number | null;
    /* The line the host opened it on, until the host scrolls it. */
    top: EditorTopLine | null;
    wrap: boolean;
    theme: EditorTheme;
    readOnly: boolean;
    readOnlyReason: string | undefined;
    revealedLine: number | null;
    focused = false;
    indentation: EditorIndentation;
    /* How often the host asked it to read the code face off the page again. */
    fontRefreshes = 0;
    disposed = false;
    /* What the host asked to find last; null once it ended the find. */
    findQuery: EditorFindQuery | null = null;
    findState: EditorFindState = { count: 0, current: null };
    /* The document of the real editor, so the text, the carets and the history behave alike. */
    private readonly model: DocumentModel;
    /* Where the caret listeners last heard the caret was. */
    private caretOffset = 0;
    private readonly changes = new Set<Listener>();
    private readonly textChanges = new Set<(change: EditorTextChange) => void>();
    private readonly saves = new Set<Listener>();
    private readonly blurs = new Set<Listener>();
    private readonly finds = new Set<(state: EditorFindState) => void>();

    constructor(element: HTMLElement, options: EditorOptions) {
        this.element = element;
        this.model = new DocumentModel(options.text);
        this.language = options.language;
        this.path = options.path;
        this.wrap = options.wrap ?? false;
        this.indentation = options.indentation ?? { tabSize: 4, insertSpaces: true };
        this.smartKeys = options.smartKeys ?? {};
        this.theme = options.theme;
        this.readOnly = options.readOnly ?? false;
        this.readOnlyReason = options.readOnlyReason;
        this.label = options.label ?? 'Code editor';
        this.todoWords = options.todoWords;
        this.fontSize = options.fontSize ?? null;
        this.revealedLine = options.line ?? null;
        this.column = options.column ?? null;
        this.scrollTop = options.scrollTop ?? null;
        this.top = options.top ?? null;
        this.messages = options.messages ?? {};
        this.whitespace = options.whitespace === true;
        this.rightMargin = options.rightMargin ?? null;
        const whole = options.partial !== true;
        this.guides = whole && options.guides !== false;
        this.stickyScroll = whole && options.stickyScroll !== false;
        this.foldOutline = whole ? (options.foldOutline ?? 'hover') : 'off';
        this.blocks = whole ? null : [];
        this.folds = (whole && options.folding !== false ? options.folds : undefined) ?? { collapsed: [], custom: [] };

        if (options.line !== undefined) {
            const line = this.lineNumbered(options.line);
            const offset = Math.min(line.end, line.start + Math.max(0, (options.column ?? 1) - 1));
            this.model.setSelections([{ anchor: offset, head: offset }]);
            this.caretOffset = this.model.getPrimary().head;
        }
    }

    /* The line of a one-based line number, clamped to the text. */
    private lineNumbered(line: number): { start: number; end: number } {
        return this.model.getLine((Math.trunc(line) || 1) - 1);
    }

    /* A person's edit: the text changes, the caret lands behind what changed and every change listener hears it. A read-only editor refuses it, as the real editor does. */
    type(text: string): void {
        this.assertLive();
        const span = changedSpan(this.model.getText(), text);

        if (this.readOnly || span === null) {
            return;
        }

        const change = { from: span.start, to: span.end, insertedLength: span.text.length };
        const end = span.start + span.text.length;

        const others = this.otherSelections().map((selection) => ({
            anchor: mapOffset(selection.anchor, [change]),
            head: mapOffset(selection.head, [change])
        }));

        this.edit(() =>
            this.model.applyEdits([{ from: span.start, to: span.end, text: span.text }], {
                source: 'input',
                selections: [...others, { anchor: end, head: end }]
            })
        );
    }

    /* Mod+S inside the editor. */
    save(): void {
        this.assertLive();
        emit(this.saves);
    }

    blur(): void {
        this.assertLive();
        this.focused = false;
        emit(this.blurs);
    }

    getText(): string {
        return this.model.getText();
    }

    /* Split into the stretches the real editor splits it into, so the carets and tracked ranges follow it alike. */
    setText(text: string, options: EditorSetTextOptions = {}): void {
        this.assertLive();
        const edits = changedSpans(this.model.getText(), text).map((span) => ({ from: span.start, to: span.end, text: span.text }));
        this.edit(() => this.model.applyEdits(edits, { source: 'external', clearHistory: options.clearHistory }));
    }

    /*
     * Runs a change of the document and tells the listeners in the real editor's order: the caret's, the text's,
     * then the change listeners for anything but a change from outside. They hear it from here, since the document
     * catches what its own listeners throw and a test has to see it. False when the text stays as it was.
     */
    private edit(change: () => boolean): boolean {
        const snapshots: EditorSnapshot[] = [];
        const subscription = this.model.subscribe((snapshot) => snapshots.push(snapshot));
        const changed = change();
        subscription.dispose();

        if (!changed) {
            return false;
        }

        const { changes = [], contentEdits = [], source = 'external' } = snapshots[0]!;
        changes.forEach((batch) => this.followTracked(batch));
        this.dropGhost();
        this.announceCaret();

        if (contentEdits.length > 0) {
            emit(this.textChanges, {
                source,
                changes: contentEdits.map(({ start, end, text }) => ({
                    range: { start: { line: start.line, character: start.column }, end: { line: end.line, character: end.column } },
                    text
                }))
            });
        }

        if (source !== 'external') {
            emit(this.changes);
        }

        return true;
    }

    private announceCaret(): void {
        const { head } = this.model.getPrimary();

        if (head !== this.caretOffset) {
            this.caretOffset = head;
            emit(this.carets, this.positionAt(head));
        }
    }

    private readonly tracked = new Set<{ from: number; to: number; lost: boolean }>();

    private followTracked(changes: readonly DocumentChange[]): void {
        for (const entry of this.tracked) {
            const mapped = mapTrackedRange(entry.from, entry.to, changes);

            if (mapped === null) {
                this.tracked.delete(entry);
                entry.lost = true;
            } else {
                Object.assign(entry, mapped);
            }
        }
    }

    trackRange(range: EditorRange): EditorTrackedRange {
        const entry = { from: this.offsetAt(range.start), to: this.offsetAt(range.end), lost: false };
        this.tracked.add(entry);

        return {
            get: () => (entry.lost ? null : { start: this.positionAt(entry.from), end: this.positionAt(entry.to) }),
            dispose: () => {
                entry.lost = true;
                this.tracked.delete(entry);
            }
        };
    }

    onTextChange(listener: (change: EditorTextChange) => void): () => void {
        return subscribe(this.textChanges, listener);
    }

    positionAt(offset: number): EditorPosition {
        const { line, column } = this.model.positionAt(offset);

        return { line, character: column };
    }

    textInRange(range: EditorRange): string {
        return this.model.slice(this.offsetAt(range.start), this.offsetAt(range.end));
    }

    offsetAt(position: EditorPosition): number {
        return this.model.offsetAt({ line: position.line, column: position.character });
    }

    onChange(listener: Listener): () => void {
        return subscribe(this.changes, listener);
    }

    onSave(listener: Listener): () => void {
        return subscribe(this.saves, listener);
    }

    onBlur(listener: Listener): () => void {
        return subscribe(this.blurs, listener);
    }

    /* How the host last asked the view to follow a jump. */
    lastReveal: EditorReveal | null = null;

    revealLine(line: number, reveal: EditorReveal = 'center'): void {
        this.revealedLine = line;
        this.lastReveal = reveal;
        const { start } = this.lineNumbered(line);
        this.select([{ anchor: start, head: start }]);
    }

    /* Counts plain occurrences only; the matcher itself is the editor's, and a test here is about the host's side. */
    find(query: EditorFindQuery | null): void {
        this.findQuery = query;
        const needle = query === null || query.text === '' ? '' : query.caseSensitive ? query.text : query.text.toLowerCase();
        const text = this.model.getText();
        const haystack = query?.caseSensitive === true ? text : text.toLowerCase();
        const count = needle === '' ? 0 : haystack.split(needle).length - 1;
        this.announceFind({ count, current: count === 0 ? null : 0 });
    }

    /* What the host asked to replace, one match at a time and all at once. */
    replacements: string[] = [];
    replaceOptions: EditorReplaceOptions[] = [];
    /* What the host last asked to show under the match. */
    replacePreview: string | null = null;
    /* What the host asked to select all matches of, and how many it was told there were. */
    selectedMatches = 0;
    lastFindFromCursor: { query: EditorFindQuery; direction: 1 | -1 } | null = null;
    replacementsOfAll: string[] = [];

    replace(replacement: string, options: EditorReplaceOptions = {}): boolean {
        this.replacements.push(replacement);
        this.replaceOptions.push(options);

        return !this.readOnly && this.findState.count > 0;
    }

    replaceAll(replacement: string, options: EditorReplaceOptions = {}): number {
        this.replacementsOfAll.push(replacement);
        this.replaceOptions.push(options);

        return this.readOnly ? 0 : this.findState.count;
    }

    async replaceAllAsync(replacement: string, options: EditorReplaceOptions = {}): Promise<number> {
        return this.replaceAll(replacement, options);
    }

    setReplacePreview(replacement: string | null): void {
        this.replacePreview = replacement;
    }

    selectFindMatches(): number {
        this.selectedMatches = this.findState.count;
        this.find(null);

        return this.selectedMatches;
    }

    findFromCursor(query: EditorFindQuery, direction: 1 | -1): boolean {
        this.lastFindFromCursor = { query, direction };

        return true;
    }

    findStep(direction: 1 | -1): void {
        const { count, current } = this.findState;

        if (count > 0) {
            this.announceFind({ count, current: ((current ?? 0) + direction + count) % count });
        }
    }

    onFind(listener: (state: EditorFindState) => void): () => void {
        return subscribe(this.finds, listener);
    }

    endFind(): void {
        this.find(null);
    }

    setWrap(wrap: boolean): void {
        this.wrap = wrap;
    }

    /* What the host handed it last; null while it reads the structure itself. */
    blocks: readonly EditorBlock[] | null;
    private readonly scopes = new Set<(scope: readonly EditorBlock[]) => void>();

    /* The marks of every layer, in the order the layers last became non-empty. */
    get changeMarks(): readonly EditorChangeMark[] {
        return [...this.changeLayers.values()].flat();
    }

    private readonly changeLayers = new Map<string, readonly EditorChangeMark[]>();

    setChangeMarks(marks: readonly EditorChangeMark[], layer = ''): void {
        if (marks.length === 0) {
            this.changeLayers.delete(layer);
        } else {
            this.changeLayers.set(layer, marks);
        }
    }

    lineHighlights: readonly EditorLineHighlight[] = [];

    setLineHighlights(highlights: readonly EditorLineHighlight[]): void {
        this.lineHighlights = highlights;
    }

    /* What the host drew as code outside the document: the text and how, and into which element. */
    codeBlocks: { container: HTMLElement; text: string; options: EditorCodeBlockOptions }[] = [];

    lineNumbers: ((line: number) => string | null) | null = null;
    lineTokens: ((line: number) => readonly LineToken[] | null | undefined) | null = null;

    setLineNumbers(labels: ((line: number) => string | null) | null): void {
        this.lineNumbers = labels;
    }

    lineLabels: ((line: number) => string | null) | null = null;

    setLineLabels(labels: ((line: number) => string | null) | null): void {
        this.lineLabels = labels;
    }

    inputPopup: EditorInputPopup | null = null;

    setInputPopup(popup: EditorInputPopup | null): void {
        this.inputPopup = popup;
    }

    /* Every sentence said, oldest first. */
    announcements: string[] = [];

    announce(message: string): void {
        this.announcements.push(message);
    }

    messages: Partial<EditorMessages>;

    setMessages(messages: Partial<EditorMessages>): void {
        this.messages = { ...this.messages, ...messages };
    }

    setLineTokens(tokens: ((line: number) => readonly LineToken[] | null | undefined) | null): void {
        this.lineTokens = tokens;
    }

    renderCode(container: HTMLElement, text: string, options: EditorCodeBlockOptions = {}): void {
        this.codeBlocks.push({ container, text, options });
    }

    remoteCursors: readonly EditorRemoteCursor[] = [];

    setRemoteCursors(cursors: readonly EditorRemoteCursor[]): void {
        this.remoteCursors = cursors;
    }

    attributionMarks: readonly EditorAttributionMark[] = [];
    private readonly attributionHovers = new Set<(hover: EditorAttributionHover | null) => void>();

    setAttributionMarks(marks: readonly EditorAttributionMark[]): void {
        this.attributionMarks = marks;
    }

    private readonly changeHovers = new Set<(hover: EditorChangeMarkHover | null) => void>();

    onChangeMarkHover(listener: (hover: EditorChangeMarkHover | null) => void): () => void {
        return subscribe(this.changeHovers, listener);
    }

    hoverChangeMark(hover: EditorChangeMarkHover | null): void {
        emit(this.changeHovers, hover);
    }

    onAttributionHover(listener: (hover: EditorAttributionHover | null) => void): () => void {
        return subscribe(this.attributionHovers, listener);
    }

    /* The pointer on the bar of a mark, or leaving it. The rect is where `rectAt` puts the mark's first line unless given. */
    hoverAttribution(id: string | null, rect?: EditorRect): void {
        const mark = id === null ? undefined : this.attributionMarks.find((candidate) => candidate.id === id);

        const hover =
            mark === undefined
                ? null
                : { id: mark.id, rect: rect ?? this.rectAt({ line: mark.startLine - 1, character: 0 }) ?? { left: 0, top: 0, right: 0, bottom: 0 } };

        emit(this.attributionHovers, hover);
    }

    readonly widgetsByOwner = new Map<string, readonly EditorWidget[]>();

    /* The default owner's rows. */
    get widgets(): readonly EditorWidget[] {
        return this.widgetsByOwner.get('default') ?? [];
    }

    /* The row ids each owner has drawn, since the editor draws a row once and keeps it for as long as its id stays. */
    private readonly drawnWidgets = new Map<string, Set<string>>();

    setWidgets(widgets: readonly EditorWidget[], owner = 'default'): void {
        if (widgets.length === 0) {
            this.widgetsByOwner.delete(owner);
            this.drawnWidgets.delete(owner);

            return;
        }

        this.widgetsByOwner.set(owner, widgets);
        const before = this.drawnWidgets.get(owner) ?? new Set<string>();

        for (const widget of widgets) {
            if (!before.has(widget.id)) {
                widget.render(this.element.ownerDocument?.createElement('div') ?? ({} as HTMLElement));
            }
        }

        this.drawnWidgets.set(owner, new Set(widgets.map((widget) => widget.id)));
    }

    readonly replacementsByOwner = new Map<string, readonly EditorReplacement[]>();

    setReplacements(replacements: readonly EditorReplacement[], owner = 'default'): void {
        if (replacements.length === 0) {
            this.replacementsByOwner.delete(owner);
        } else {
            this.replacementsByOwner.set(owner, replacements);
        }
    }

    readonly lineActionsByOwner = new Map<string, readonly EditorLineAction[]>();

    setLineActions(actions: readonly EditorLineAction[], owner = 'default'): void {
        if (actions.length === 0) {
            this.lineActionsByOwner.delete(owner);
        } else {
            this.lineActionsByOwner.set(owner, actions);
        }
    }

    codeVision: readonly EditorCodeVision[] = [];

    setCodeVision(rows: readonly EditorCodeVision[]): void {
        this.codeVision = rows;
    }

    gutterAction: EditorGutterAction | null = null;
    private readonly gutterActionListeners = new Set<(line: number) => void>();

    setGutterAction(action: EditorGutterAction | null): void {
        this.gutterAction = action;
    }

    onGutterAction(listener: (line: number) => void): () => void {
        return subscribe(this.gutterActionListeners, listener);
    }

    readonly gutterMarkersByOwner = new Map<string, readonly EditorGutterMarker[]>();
    private readonly gutterMarkerListeners = new Set<(id: string) => void>();

    setGutterMarkers(markers: readonly EditorGutterMarker[], owner = 'default'): void {
        if (markers.length === 0) {
            this.gutterMarkersByOwner.delete(owner);
        } else {
            this.gutterMarkersByOwner.set(owner, markers);
        }
    }

    onGutterMarker(listener: (id: string) => void): () => void {
        return subscribe(this.gutterMarkerListeners, listener);
    }

    pressGutterMarker(id: string): void {
        emit(this.gutterMarkerListeners, id);
    }

    pressGutterAction(): void {
        if (this.gutterAction !== null) {
            emit(this.gutterActionListeners, this.gutterAction.line);
        }
    }

    setBlocks(blocks: readonly EditorBlock[] | null): void {
        this.blocks = blocks;
    }

    onScope(listener: (scope: readonly EditorBlock[]) => void): () => void {
        return subscribe(this.scopes, listener);
    }

    /* The caret moving into blocks, for a test of what the host draws from it. */
    enterScope(scope: readonly EditorBlock[]): void {
        emit(this.scopes, scope);
    }

    smartKeys: Partial<EditorSmartKeys>;

    guides: boolean;
    stickyScroll: boolean;
    whitespace: boolean;
    rightMargin: number | null;

    setGuides(guides: boolean): void {
        this.guides = guides;
    }

    setStickyScroll(sticky: boolean): void {
        this.stickyScroll = sticky;
    }

    setWhitespace(whitespace: boolean): void {
        this.whitespace = whitespace;
    }

    setRightMargin(column: number | null): void {
        this.rightMargin = column;
    }

    foldOutline: EditorFoldOutline;
    foldHints: EditorFoldHints | null = null;

    setFoldOutline(outline: EditorFoldOutline): void {
        this.foldOutline = outline;
    }

    label: string;

    setLabel(label: string): void {
        this.label = label;
    }

    todoWords: readonly string[] | undefined;

    setTodoWords(words: readonly string[]): void {
        this.todoWords = [...words];
    }

    setFoldHints(hints: EditorFoldHints | null): void {
        this.foldHints = hints;
    }

    declarations: readonly EditorPosition[] | null = null;

    setDeclarations(positions: readonly EditorPosition[] | null): void {
        this.declarations = positions;
    }

    private readonly navigations = new Set<(from: EditorPosition) => void>();

    onNavigate(listener: (from: EditorPosition) => void): () => void {
        return subscribe(this.navigations, listener);
    }

    /* Stands for a command that navigated: tells the listeners the caret left `from`. */
    navigate(from: EditorPosition): void {
        emit(this.navigations, from);
    }

    hasFocus(): boolean {
        return this.focused;
    }

    private readonly copies = new Set<(copy: EditorCopy) => void>();

    onCopy(listener: (copy: EditorCopy) => void): () => void {
        return subscribe(this.copies, listener);
    }

    /* Stands for a copy or cut of a person: tells the listeners what went on the clipboard. */
    copy(text: string, wholeLines = false, cut = false): void {
        emit(this.copies, { text, wholeLines, cut });
    }

    readonly pastes: Array<{ text: string; options: EditorPasteOptions | undefined }> = [];

    /* Puts the text at every caret, one line per caret when the lines are as many as the carets, and leaves the carets behind it. */
    paste(text: string, options?: EditorPasteOptions): boolean {
        this.assertLive();
        this.pastes.push({ text, options });

        if (this.readOnly || text === '') {
            return false;
        }

        const lines = text.split('\n');

        const places = this.model
            .getSelections()
            .map(({ anchor, head }) => ({ from: Math.min(anchor, head), to: Math.max(anchor, head) }))
            .sort((left, right) => left.from - right.from);

        const edits = places.map((place, index) => ({ ...place, text: lines.length === places.length ? lines[index]! : text }));

        return this.edit(() => this.model.applyEdits(edits, { source: 'command' }));
    }

    wordSources: (() => readonly string[]) | null = null;

    setWordSources(source: (() => readonly string[]) | null): void {
        this.wordSources = source;
    }

    setSmartKeys(keys: Partial<EditorSmartKeys>): void {
        this.smartKeys = { ...this.smartKeys, ...keys };
    }

    setIndentation(indentation: EditorIndentation): void {
        this.indentation = indentation;
    }

    markers: readonly EditorMarker[] = [];
    highlights: readonly EditorHighlight[] = [];
    /* Where `rectAt` puts a position, which a test can move to simulate scrolling. */
    origin = { left: 100, top: 100 };
    charSize = { width: 8, height: 20 };
    private readonly carets = new Set<(position: EditorPosition) => void>();
    private readonly hovers = new Set<(hover: EditorHover | null) => void>();
    private readonly lineHeights = new Set<Listener>();
    private readonly views = new Set<Listener>();
    private readonly keys = new Set<EditorKeyHandler>();

    setMarkers(markers: readonly EditorMarker[]): void {
        this.markers = markers;
    }

    /* What the host drew as hints last, every owner's together. */
    inlayHints: readonly EditorInlayHint[] = [];
    private readonly inlayOwners = new Map<string, readonly EditorInlayHint[]>();

    setInlayHints(hints: readonly EditorInlayHint[], owner = 'default'): void {
        if (hints.length === 0) {
            this.inlayOwners.delete(owner);
        } else {
            this.inlayOwners.set(owner, hints);
        }
        this.inlayHints = [...this.inlayOwners.values()].flat();
    }

    private readonly inlayHovers = new Set<(target: EditorInlayTarget | null) => void>();
    private readonly inlayHandlers = new Set<EditorInlayClickHandler>();

    /* The hint, or part of one, the last `setInlayLink` drew as a link. */
    inlayLink: { readonly id: string; readonly part: number | null } | null = null;

    onInlayHover(listener: (target: EditorInlayTarget | null) => void): () => void {
        return subscribe(this.inlayHovers, listener);
    }

    hoverInlay(id: string | null, part: number | null = null): void {
        emit(this.inlayHovers, id === null ? null : { id, part, rect: { left: 0, top: 0, right: 40, bottom: 20 } });
    }

    onInlayClick(handler: EditorInlayClickHandler): () => void {
        return subscribe(this.inlayHandlers, handler);
    }

    /* A press on a hint as the editor sees it first; true when a handler took it. */
    clickInlay(click: Partial<EditorInlayClick> & Pick<EditorInlayClick, 'id'>): boolean {
        const full: EditorInlayClick = { part: null, mod: false, alt: false, shift: false, clicks: 1, touch: false, ...click };

        return [...this.inlayHandlers].some((handler) => handler(full));
    }

    setInlayLink(target: { readonly id: string; readonly part: number | null } | null): void {
        this.inlayLink = target;
    }

    /* The suggestion after the caret now, which any change of the text takes away as the real editor does. Its accessory is mounted and disposed as there too. */
    ghost: EditorGhostText | null = null;
    private ghostSerial = 0;
    private ghostDispose: (() => void) | void = undefined;

    setGhostText(ghost: EditorGhostText | null): void {
        const serial = this.dropGhost();

        // A disposer that set a ghost of its own came later than this call.
        if (serial !== this.ghostSerial) {
            return;
        }

        this.ghost = ghost === null || ghost.text === '' ? null : ghost;

        if (this.ghost?.accessory === undefined) {
            return;
        }

        const dispose = this.ghost.accessory(this.element.ownerDocument?.createElement('div') ?? ({} as HTMLElement));

        if (serial !== this.ghostSerial) {
            dispose?.();

            return;
        }

        this.ghostDispose = dispose;
    }

    /* Takes the ghost away and disposes its accessory, returning the serial a caller compares after it. */
    private dropGhost(): number {
        const serial = ++this.ghostSerial;
        const dispose = this.ghostDispose;
        this.ghost = null;
        this.ghostDispose = undefined;
        dispose?.();

        return serial;
    }

    semanticTokens: readonly EditorSemanticToken[] | null = null;

    setSemanticTokens(tokens: readonly EditorSemanticToken[] | null): void {
        this.semanticTokens = tokens;
    }

    link: EditorRange | null = null;

    setLink(range: EditorRange | null): void {
        this.link = range;
    }

    setHighlights(highlights: readonly EditorHighlight[]): void {
        this.highlights = highlights;
    }

    getCaret(): EditorPosition {
        return this.positionAt(this.model.getPrimary().head);
    }

    /* The primary caret; setting it tells no listener. */
    get caret(): EditorPosition {
        return this.getCaret();
    }

    set caret(position: EditorPosition) {
        const offset = this.offsetAt(position);
        this.model.setSelections([...this.otherSelections(), { anchor: offset, head: offset }]);
    }

    private otherSelections(): readonly Selection[] {
        return this.model.getSelections().slice(0, -1);
    }

    folds: EditorFolds;

    getFolds(): EditorFolds {
        return this.folds;
    }

    setFolds(folds: EditorFolds): void {
        this.folds = folds;
    }

    getScrollTop(): number {
        return this.scrollTop ?? 0;
    }

    getViewState(): EditorViewState {
        const caret = this.getCaret();

        return {
            scrollTop: this.getScrollTop(),
            ...(this.top === null ? {} : { top: this.top }),
            line: caret.line + 1,
            column: caret.character + 1,
            folds: this.folds
        };
    }

    /* The primary selection, or null when it is only a caret; setting it tells no listener. */
    get selection(): EditorRange | null {
        const primary = this.model.getPrimary();

        return primary.anchor === primary.head ? null : this.rangeOf(primary);
    }

    set selection(range: EditorRange | null) {
        const head = this.offsetAt(range?.end ?? this.getCaret());
        this.model.setSelections([...this.otherSelections(), { anchor: range === null ? head : this.offsetAt(range.start), head }]);
    }

    /* A test supplies the measured height; this fake has no layout. */
    contentHeight = 0;

    setScrollTop(top: number): void {
        if (Number.isFinite(top) && this.getScrollTop() !== Math.max(0, top)) {
            this.scrollTop = Math.max(0, top);
            this.top = null;
            emit(this.views);
        }
    }

    getLineHeight(line: number): number {
        return Number.isInteger(line) && line >= 0 && line < this.model.getLineCount() ? this.charSize.height : 0;
    }

    getBaseLineHeight(): number {
        return this.charSize.height;
    }

    onLineHeights(listener: Listener): () => void {
        return subscribe(this.lineHeights, listener);
    }

    getContentHeight(): number {
        return this.contentHeight;
    }

    getSelection(): EditorRange {
        return this.rangeOf(this.model.getPrimary());
    }

    private rangeOf({ anchor, head }: Selection): EditorRange {
        return { start: this.positionAt(Math.min(anchor, head)), end: this.positionAt(Math.max(anchor, head)) };
    }

    get otherCarets(): EditorPosition[] {
        return this.otherSelections().map((selection) => this.positionAt(selection.head));
    }

    set otherCarets(positions: EditorPosition[]) {
        const others = positions.map((position) => this.offsetAt(position)).map((offset) => ({ anchor: offset, head: offset }));
        this.model.setSelections([...others, this.model.getPrimary()]);
    }

    getSelections(): EditorRange[] {
        return this.model.getSelections().map((selection) => this.rangeOf(selection));
    }

    setSelections(ranges: readonly EditorRange[], reveal: EditorReveal = 'relative'): void {
        if (ranges.length === 0) {
            return;
        }

        this.lastReveal = reveal;
        this.select(ranges.map((range) => ({ anchor: this.offsetAt(range.start), head: this.offsetAt(range.end) })));
    }

    getIndentation(): EditorIndentation {
        return this.indentation;
    }

    setCaret(position: EditorPosition, reveal: EditorReveal = 'relative'): void {
        const offset = this.offsetAt(position);
        this.lastReveal = reveal;
        this.revealedLine = this.positionAt(offset).line + 1;
        this.select([{ anchor: offset, head: offset }]);
    }

    setSelection(range: EditorRange, reveal: EditorReveal = 'relative'): void {
        this.lastReveal = reveal;
        this.select([{ anchor: this.offsetAt(range.start), head: this.offsetAt(range.end) }]);
    }

    private select(selections: readonly Selection[]): void {
        this.model.setSelections(selections);
        this.announceCaret();
    }

    /* The caret a person's click or key moved, which the caret listeners hear even where it already was, so a test can replay a move. The other carets stay. */
    moveCaret(position: EditorPosition): void {
        this.caret = position;
        this.caretOffset = this.model.getPrimary().head;
        emit(this.carets, this.getCaret());
    }

    onCaret(listener: (position: EditorPosition) => void): () => void {
        return subscribe(this.carets, listener);
    }

    onHover(listener: (hover: EditorHover | null) => void): () => void {
        return subscribe(this.hovers, listener);
    }

    hover(position: EditorPosition | null): void {
        const hover = position === null ? null : { position, rect: this.rectAt(position)! };
        emit(this.hovers, hover);
    }

    rectAt(position: EditorPosition): EditorRect | null {
        const left = this.origin.left + position.character * this.charSize.width;
        const top = this.origin.top + position.line * this.charSize.height;

        return { left, top, right: left + this.charSize.width, bottom: top + this.charSize.height };
    }

    onViewChange(listener: Listener): () => void {
        return subscribe(this.views, listener);
    }

    /* What `getVisibleRange` answers; the whole text until a test scrolls. */
    visibleRange: EditorRange | null = null;

    getVisibleRange(): EditorRange {
        return this.visibleRange ?? { start: { line: 0, character: 0 }, end: this.positionAt(Number.MAX_SAFE_INTEGER) };
    }

    /* The editor scrolling, to a range of lines when a test says which. */
    scroll(range?: EditorRange): void {
        if (range !== undefined) {
            this.visibleRange = range;
        }

        emit(this.views);
    }

    /* What `setSelectionRanges` was last given. */
    selectionRanges: EditorSelectionRanges | null = null;

    setSelectionRanges(provider: EditorSelectionRanges | null): void {
        this.selectionRanges = provider;
    }

    onKeyDown(handler: EditorKeyHandler): () => void {
        return subscribe(this.keys, handler);
    }

    private readonly clickHandlers = new Set<EditorClickHandler>();
    private readonly contextListeners = new Set<(menu: EditorContextMenu) => void>();

    onClick(handler: EditorClickHandler): () => void {
        return subscribe(this.clickHandlers, handler);
    }

    onContextMenu(listener: (menu: EditorContextMenu) => void): () => void {
        return subscribe(this.contextListeners, listener);
    }

    /* A press on a character as the editor sees it first; true when a handler took it, and the caret stays where it is otherwise only until the test moves it. */
    click(click: EditorClick): boolean {
        return [...this.clickHandlers].some((handler) => handler(click));
    }

    openContextMenu(menu: EditorContextMenu): void {
        emit(this.contextListeners, menu);
    }

    /* A key as the editor sees it first; true when a handler took it. */
    press(event: Pick<KeyboardEvent, 'key'> & Partial<KeyboardEvent>): boolean {
        const full = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: () => undefined, ...event } as KeyboardEvent;

        return [...this.keys].some((handler) => handler(full));
    }

    applyEdits(edits: readonly EditorContentChange[], options: EditorApplyEditsOptions = {}): boolean {
        if (this.readOnly || edits.length === 0) {
            return false;
        }

        const { mapSelections } = options;

        const selectionPositions =
            mapSelections &&
            this.model.getSelections().map((selection) => {
                const { start, end } = mapSelections(this.rangeOf(selection));
                const from = { line: start.line, column: start.character };
                const to = { line: end.line, column: end.character };

                // A backward selection stays backward, as the real editor places it.
                return selection.head < selection.anchor ? { anchor: to, head: from } : { anchor: from, head: to };
            });

        const offsetEdits = edits.map((edit) => ({ from: this.offsetAt(edit.range.start), to: this.offsetAt(edit.range.end), text: edit.text }));

        return this.edit(() => {
            try {
                return this.model.applyEdits(offsetEdits, { source: 'command', joinPrevious: options.mergeUndo === true, selectionPositions });
            } catch {
                // The document throws for edits that overlap, which the real editor refuses.
                return false;
            }
        });
    }

    /* The options of every cleanup asked for, in order; the fake changes no text for them. */
    readonly cleanups: EditorWhitespaceCleanup[] = [];
    /* How often the text was marked as saved, by a cleanup or on its own. */
    savedMarks = 0;

    cleanUpWhitespace(options: EditorWhitespaceCleanup): boolean {
        this.cleanups.push({ ...options });
        this.markSaved();

        return false;
    }

    markSaved(): void {
        this.savedMarks += 1;
    }

    setTheme(theme: EditorTheme): void {
        this.theme = theme;
    }

    refreshFont(): void {
        this.fontRefreshes += 1;
    }

    /* The size `setFontSize` set, null for the page's. */
    fontSize: number | null = null;
    private readonly fontSizeListeners = new Set<(size: number | null) => void>();

    setFontSize(size: number | null): void {
        this.fontSize = size;
    }

    getFontSize(): number {
        return this.fontSize ?? 13;
    }

    onFontSizeChange(listener: (size: number | null) => void): () => void {
        return subscribe(this.fontSizeListeners, listener);
    }

    /* What a person zooming would do: the new size goes to the listeners. */
    zoomTo(size: number | null): void {
        this.fontSize = size;
        emit(this.fontSizeListeners, size);
    }

    setReadOnly(readOnly: boolean, reason?: string): void {
        this.readOnly = readOnly;
        this.readOnlyReason = reason;
    }

    isReadOnly(): boolean {
        return this.readOnly;
    }

    placeAt(position: EditorPosition): EditorTextPlace {
        return placeAt(this.model, this, position, this.language ?? 'plaintext');
    }

    postfixOperands(dot: EditorPosition): readonly EditorPostfixOperand[] {
        return postfixOperands(this.model, this, dot, this.language ?? 'plaintext');
    }

    surroundShape(range: EditorRange): EditorSurroundShape | null {
        return surroundShape(this.model, this, range, this.language ?? 'plaintext');
    }

    unwrapTargets(position: EditorPosition): readonly EditorUnwrapTarget[] {
        const unit = this.indentation.insertSpaces ? ' '.repeat(this.indentation.tabSize) : '\t';

        return unwrapTargets(this.model, this, position, this.language ?? 'plaintext', unit);
    }

    /* The commands run, in order; of its own the fake carries out only undo and redo. */
    readonly commands: EditorRunCommand[] = [];

    runCommand(command: EditorRunCommand): boolean {
        this.commands.push(command);

        return (command === 'undo' || command === 'redo') && !this.readOnly && this.edit(() => this.model[command]());
    }

    focus(): void {
        this.focused = true;
    }

    dispose(): void {
        this.disposed = true;
        this.changes.clear();
        this.textChanges.clear();
        this.carets.clear();
        this.navigations.clear();
        this.copies.clear();
        this.hovers.clear();
        this.inlayHovers.clear();
        this.inlayHandlers.clear();
        this.attributionHovers.clear();
        this.views.clear();
        this.lineHeights.clear();
        this.keys.clear();
        this.saves.clear();
        this.blurs.clear();
        this.finds.clear();
        this.scopes.clear();
        this.clickHandlers.clear();
        this.contextListeners.clear();
        this.changeHovers.clear();
        this.gutterActionListeners.clear();
        this.gutterMarkerListeners.clear();
        this.fontSizeListeners.clear();
        this.tracked.clear();
        this.dropGhost();
    }

    private announceFind(state: EditorFindState): void {
        this.findState = state;
        emit(this.finds, state);
    }

    /* A test that drives an editor its host already disposed has found a leak. */
    private assertLive(): void {
        if (this.disposed) {
            throw new Error('The editor is disposed');
        }
    }
}

export class FakeEditorEngine implements EditorEngine {
    readonly editors: FakeEditor[] = [];

    mount(element: HTMLElement, options: EditorOptions): FakeEditor {
        const editor = new FakeEditor(element, options);
        this.editors.push(editor);

        return editor;
    }

    /* The editor mounted last, which is the one a test of a single editor drives. */
    get last(): FakeEditor {
        const editor = this.editors.at(-1);

        if (!editor) {
            throw new Error('No editor was mounted');
        }

        return editor;
    }
}
