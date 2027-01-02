import { changedSpans, DocumentModel, type EditorSnapshot, type FoldHints, replacementText } from '@adecore/editor-core';
import { InputController } from './controller.ts';
import { GrammarPreparation } from './grammar-preparation.ts';
import { fillLens, lensSignature } from './lens.ts';
import { emit, type Listener, subscribe } from './listeners.ts';
import { MAX_REPLACEMENT_CHARACTERS } from './search-protocol.ts';
import { resolveSmartKeys } from './smart-keys.ts';
import { placeAt, postfixOperands, surroundShape, unwrapTargets } from './text-queries.ts';
import type {
    Editor,
    EditorAttributionHover,
    EditorAttributionMark,
    EditorBlock,
    EditorCodeBlockOptions,
    EditorLineAction,
    EditorLineHighlight,
    LineToken,
    EditorChangeMark,
    EditorChangeMarkHover,
    EditorCodeVision,
    EditorClickHandler,
    EditorContextMenu,
    EditorCopy,
    EditorContentChange,
    EditorEngine,
    EditorFindQuery,
    EditorFoldHints,
    EditorFoldOutline,
    EditorFolds,
    EditorIndentation,
    EditorFindState,
    EditorReplaceOptions,
    EditorGutterAction,
    EditorGutterMarker,
    EditorReplacement,
    EditorHighlight,
    EditorHover,
    EditorGhostText,
    EditorInlayClickHandler,
    EditorInlayHint,
    EditorInlayTarget,
    EditorKeyHandler,
    EditorPasteOptions,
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
    EditorSemanticToken,
    EditorSmartKeys,
    EditorApplyEditsOptions,
    EditorSetTextOptions,
    EditorTextChange,
    EditorTrackedRange,
    EditorTheme,
    EditorWhitespaceCleanup,
    EditorViewState,
    EditorWidget,
    SmartEditorEngineOptions
} from './types.ts';
import { EditorView, type ViewSettings } from './view.ts';
import { clampFontSize, type FontSizeRange, fontSizeRange } from './zoom.ts';

const DEFAULT_TAB_SIZE = 4;
const DEFAULT_LABEL = 'Code editor';
const DEFAULT_WIDGET_OWNER = 'default';
/* The space a hint's padding keeps clear; a whole pixel count so the pill stays on the pixel grid. */
const INLAY_GAP = 4;

function live<T>(source: T | (() => T)): () => T {
    return typeof source === 'function' ? (source as () => T) : () => source;
}

class SmartEditor implements Editor {
    private readonly model: DocumentModel;
    private readonly settings: ViewSettings;
    private readonly view: EditorView;
    private readonly controller: InputController;
    private readonly grammarPreparation: GrammarPreparation;
    private readonly changes = new Set<Listener>();
    private readonly textChanges = new Set<(change: EditorTextChange) => void>();
    private readonly carets = new Set<(position: EditorPosition) => void>();
    private caretOffset = 0;
    private readonly saves = new Set<Listener>();
    private readonly blurs = new Set<Listener>();
    private readonly fontSizes = new Set<(size: number | null) => void>();
    private readonly fontSizeRange: FontSizeRange;
    private fontSize: number | null = null;
    private readonly subscription: { dispose(): void };
    private language: string | undefined;
    private theme: EditorTheme;
    private revision: number;
    private lensRows = new Map<string, EditorCodeVision>();
    private lensRevisions = new Map<string, { signature: string; revision: number }>();
    private tokenizerRequest = 0;
    private settingText = false;
    private disposed = false;

    private readonly engine: SmartEditorEngineOptions;

    constructor(engine: SmartEditorEngineOptions, element: HTMLElement, options: EditorOptions) {
        this.engine = engine;
        this.fontSizeRange = fontSizeRange(options.zoom);
        this.model = new DocumentModel(options.text);
        this.language = options.language;
        this.theme = options.theme;

        const whole = options.partial !== true;

        this.settings = {
            searchWorker: engine.searchWorker,
            language: options.language,
            tabSize: options.indentation?.tabSize ?? DEFAULT_TAB_SIZE,
            insertSpaces: options.indentation?.insertSpaces ?? true,
            readOnly: options.readOnly ?? false,
            readOnlyReason: options.readOnlyReason,
            wrap: options.wrap ?? false,
            smartKeys: resolveSmartKeys(options.smartKeys),
            messages: options.messages ?? {},
            label: options.label ?? DEFAULT_LABEL,
            guides: whole && options.guides !== false,
            brackets: whole,
            stickyScroll: whole && options.stickyScroll !== false,
            whitespace: options.whitespace === true,
            rightMargin: options.rightMargin ?? null,
            foldOutline: whole ? (options.foldOutline ?? 'hover') : 'off',
            folding: whole && options.folding !== false,
            todoWords: options.todoWords
        };

        this.view = new EditorView(element, this.model, this.settings);

        if (!whole) {
            this.view.setBlocks([]);
        }
        this.grammarPreparation = new GrammarPreparation(this.model, () => this.view.grammarChanged());

        const engineHandBack = live(engine.handBack ?? []);
        const mountHandBack = live(options.handBack ?? []);

        this.controller = new InputController(this.view, {
            handBack: () => [...engineHandBack(), ...mountHandBack()],
            keymap: live(engine.keymap),
            apple: engine.apple ?? false,
            save: () => emit(this.saves),
            blur: () => emit(this.blurs),
            zoom: (step) => this.zoom(step),
            wheelZooms: () => options.zoom?.wheel !== false
        });

        if (options.fontSize !== undefined) {
            this.setFontSize(options.fontSize);
        }

        this.revision = this.model.getRevision();
        this.caretOffset = this.model.getPrimary().head;

        this.subscription = this.model.subscribe((snapshot) => {
            this.caretMoved(snapshot.selections.at(-1)!.head);

            if (snapshot.revision !== this.revision) {
                this.revision = snapshot.revision;
                this.grammarPreparation.edited(snapshot.changes ?? []);

                if (snapshot.contentEdits !== undefined && snapshot.contentEdits.length > 0) {
                    this.announceTextChange(snapshot.contentEdits, snapshot.source ?? 'external', snapshot.typed === true);
                }

                if (!this.settingText) {
                    emit(this.changes);
                }
            }
        });

        this.loadTokenizer();

        this.view.place(() => {
            if (options.folds !== undefined || options.foldDefaults !== undefined) {
                this.view.restoreFolds(options.folds ?? null, options.foldDefaults);
            }

            this.placeCursor(options);
        });

        if (options.scrollTop !== undefined || options.top !== undefined) {
            // Right after the write that laid the page out, so the draw reads its geometry for free.
            this.view.render();
        }
    }

    private placeCursor(options: EditorOptions): void {
        if (options.line !== undefined) {
            const line = this.clampLine(options.line);
            const bounds = this.model.getLine(line);
            const offset = Math.min(bounds.end, bounds.start + Math.max(0, (options.column ?? 1) - 1));
            this.model.setSelections([{ anchor: offset, head: offset }]);

            if (options.scrollTop === undefined && options.top === undefined) {
                // A file opens where it is told to, without traveling there.
                this.view.revealOffset(offset, 'center', false);
            }
        }

        if (options.top !== undefined) {
            this.view.openAtLine(this.clampLine(options.top.line), options.top.offset);
        } else if (options.scrollTop !== undefined) {
            this.view.openAt(options.scrollTop);
        }
    }

    /* Applies a setting, unless it has that value already: hosts hand over on mounting what the editor mounted with. */
    private applySetting<Key extends keyof ViewSettings>(key: Key, value: ViewSettings[Key]): void {
        if (this.settings[key] !== value) {
            this.settings[key] = value;
            this.view.applySettings();
        }
    }

    private loadTokenizer(): void {
        const request = ++this.tokenizerRequest;
        this.grammarPreparation.begin();

        void this.engine
            .scopeColors?.(this.theme)
            .catch(() => null)
            .then((colors) => {
                if (!this.disposed && request === this.tokenizerRequest) {
                    this.view.setScopeColors(colors);
                }
            });

        void this.engine
            .tokenizer(this.language, this.theme, this.model.getText())
            .catch(() => null)
            .then((tokenizer) => {
                if (!this.disposed && request === this.tokenizerRequest) {
                    this.view.setTokenizer(tokenizer);
                    this.grammarPreparation.ready(tokenizer);
                }
            });
    }

    getText(): string {
        return this.model.getText();
    }

    setText(text: string, options: EditorSetTextOptions = {}): void {
        const spans = changedSpans(this.model.getText(), text);

        if (spans.length === 0 && !options.clearHistory) {
            return;
        }

        this.settingText = true;

        try {
            // Edits and not a reset, which would put the cursor on line one.
            this.model.applyEdits(
                spans.map((span) => ({ from: span.start, to: span.end, text: span.text })),
                { source: 'external', clearHistory: options.clearHistory }
            );
        } finally {
            this.settingText = false;
        }
    }

    onChange(listener: Listener): () => void {
        return subscribe(this.changes, listener);
    }

    onTextChange(listener: (change: EditorTextChange) => void): () => void {
        return subscribe(this.textChanges, listener);
    }

    private announceTextChange(edits: NonNullable<EditorSnapshot['contentEdits']>, source: EditorTextChange['source'], typed: boolean): void {
        const change: EditorTextChange = {
            source,
            ...(typed ? { typed } : {}),
            changes: edits.map((edit) => ({
                range: { start: { line: edit.start.line, character: edit.start.column }, end: { line: edit.end.line, character: edit.end.column } },
                text: edit.text
            }))
        };

        emit(this.textChanges, change);
    }

    private caretMoved(head: number): void {
        if (head === this.caretOffset) {
            return;
        }

        this.caretOffset = head;
        emit(this.carets, this.positionAt(head));
    }

    getCaret(): EditorPosition {
        return this.positionAt(this.model.getPrimary().head);
    }

    getScrollTop(): number {
        return this.view.scrollPlace.y;
    }

    getViewState(): EditorViewState {
        const caret = this.getCaret();
        const top = this.view.keptTopLine;

        return {
            scrollTop: this.view.keptScrollTop,
            ...(top === null ? {} : { top: { line: top.line + 1, offset: top.offset } }),
            line: caret.line + 1,
            column: caret.character + 1,
            folds: this.getFolds()
        };
    }

    setScrollTop(top: number): void {
        this.view.setScrollTop(top);
    }

    getLineHeight(line: number): number {
        return this.view.getLineHeight(line);
    }

    getBaseLineHeight(): number {
        return this.view.layout.metrics.lineHeight;
    }

    onLineHeights(listener: Listener): () => void {
        return this.view.onLineHeights(listener);
    }

    getContentHeight(): number {
        return this.view.contentHeight;
    }

    getSelection(): EditorRange {
        return this.rangeOf(this.model.getPrimary());
    }

    getSelections(): EditorRange[] {
        return this.model.getSelections().map((selection) => this.rangeOf(selection));
    }

    private rangeOf({ anchor, head }: { anchor: number; head: number }): EditorRange {
        return { start: this.positionAt(Math.min(anchor, head)), end: this.positionAt(Math.max(anchor, head)) };
    }

    getIndentation(): EditorIndentation {
        return { tabSize: this.settings.tabSize, insertSpaces: this.settings.insertSpaces };
    }

    setCaret(position: EditorPosition, reveal: EditorReveal = 'relative'): void {
        const offset = this.offsetAt(position);
        this.model.setSelections([{ anchor: offset, head: offset }]);
        this.view.revealOffset(offset, reveal);
    }

    setSelection(range: EditorRange, reveal: EditorReveal = 'relative'): void {
        const head = this.offsetAt(range.end);
        this.model.setSelections([{ anchor: this.offsetAt(range.start), head }]);
        this.view.revealOffset(head, reveal);
    }

    setSelections(ranges: readonly EditorRange[], reveal: EditorReveal = 'relative'): void {
        const last = ranges.at(-1);

        if (last === undefined) {
            return;
        }

        this.model.setSelections(ranges.map((range) => ({ anchor: this.offsetAt(range.start), head: this.offsetAt(range.end) })));
        this.view.revealOffset(this.offsetAt(last.end), reveal);
    }

    onCaret(listener: (position: EditorPosition) => void): () => void {
        return subscribe(this.carets, listener);
    }

    onHover(listener: (hover: EditorHover | null) => void): () => void {
        return this.view.onHover((offset) => {
            const rect = offset === null ? null : this.view.clientRectOf(offset);
            listener(offset === null || rect === null ? null : { position: this.positionAt(offset), rect });
        });
    }

    rectAt(position: EditorPosition): EditorRect | null {
        return this.view.clientRectOf(this.offsetAt(position));
    }

    onViewChange(listener: Listener): () => void {
        return this.view.onViewChange(listener);
    }

    onClick(handler: EditorClickHandler): () => void {
        return this.controller.onClick(handler);
    }

    onContextMenu(listener: (menu: EditorContextMenu) => void): () => void {
        return this.controller.onContextMenu(listener);
    }

    onKeyDown(handler: EditorKeyHandler): () => void {
        return this.controller.onKeyDown(handler);
    }

    setSelectionRanges(provider: EditorSelectionRanges | null): void {
        this.controller.setSelectionRanges(provider);
    }

    applyEdits(edits: readonly EditorContentChange[], options: EditorApplyEditsOptions = {}): boolean {
        if (this.settings.readOnly || edits.length === 0) {
            return false;
        }

        try {
            const { mapSelections } = options;

            return this.model.applyEdits(
                edits.map((edit) => ({ from: this.offsetAt(edit.range.start), to: this.offsetAt(edit.range.end), text: edit.text })),
                {
                    source: 'command',
                    joinPrevious: options.mergeUndo === true,
                    selectionPositions:
                        mapSelections &&
                        this.model.getSelections().map((selection) => {
                            const { start, end } = mapSelections(this.rangeOf(selection));
                            const from = { line: start.line, column: start.character };
                            const to = { line: end.line, column: end.character };

                            if (selection.head < selection.anchor) {
                                return { anchor: to, head: from };
                            }

                            return {
                                anchor: from,
                                head: selection.head === selection.anchor && start.line === end.line && start.character === end.character ? from : to
                            };
                        })
                }
            );
        } catch {
            return false;
        }
    }

    cleanUpWhitespace(options: EditorWhitespaceCleanup): boolean {
        const changed = !this.settings.readOnly && this.model.cleanUpWhitespace({ ...options, language: this.settings.language });
        this.model.markSaved();

        return changed;
    }

    markSaved(): void {
        this.model.markSaved();
    }

    setMarkers(markers: readonly EditorMarker[]): void {
        this.view.setMarkers(
            markers.map((marker) => ({
                severity: marker.severity,
                from: this.offsetAt(marker.range.start),
                to: this.offsetAt(marker.range.end),
                unnecessary: marker.unnecessary === true,
                deprecated: marker.deprecated === true,
                ...(marker.message === undefined ? {} : { message: marker.message })
            }))
        );
    }

    setInlayHints(hints: readonly EditorInlayHint[], owner: string = DEFAULT_WIDGET_OWNER): void {
        const prefix = owner === DEFAULT_WIDGET_OWNER ? '' : `${owner}:`;

        this.view.setInlays(
            owner,
            hints.map((hint, index) => ({
                id: hint.id ?? `${prefix}hint-${index}`,
                at: this.offsetAt(hint.position),
                text: hint.label,
                ...(hint.parts === undefined ? {} : { parts: hint.parts }),
                ...(hint.paddingLeft ? { gapLeft: INLAY_GAP } : {}),
                ...(hint.paddingRight ? { gapRight: INLAY_GAP } : {}),
                ...(hint.swatch === undefined ? {} : { swatch: hint.swatch })
            }))
        );
    }

    onInlayHover(listener: (target: EditorInlayTarget | null) => void): () => void {
        return this.view.onInlayHover(listener);
    }

    onInlayClick(handler: EditorInlayClickHandler): () => void {
        return this.controller.onInlayClick(handler);
    }

    setInlayLink(target: { readonly id: string; readonly part: number | null } | null): void {
        this.view.setInlayLink(target);
    }

    setGhostText(ghost: EditorGhostText | null): void {
        this.view.setGhost(ghost === null ? null : { at: this.offsetAt(ghost.position), text: ghost.text, accessory: ghost.accessory });
    }

    setSemanticTokens(tokens: readonly EditorSemanticToken[] | null): void {
        this.view.setSemanticTokens(
            tokens === null
                ? null
                : tokens.map((token) => {
                      const from = this.offsetAt({ line: token.line, character: token.character });

                      return { from, to: from + token.length, scopes: token.scopes, within: token.within };
                  })
        );
    }

    setHighlights(highlights: readonly EditorHighlight[]): void {
        this.view.setOccurrences(
            highlights.map((highlight) => ({ from: this.offsetAt(highlight.range.start), to: this.offsetAt(highlight.range.end), kind: highlight.kind }))
        );
    }

    setLink(range: EditorRange | null): void {
        this.view.setLink(range === null ? null : { from: this.offsetAt(range.start), to: this.offsetAt(range.end) });
    }

    getVisibleRange(): EditorRange {
        const { first, last } = this.view.visibleLines();

        return { start: { line: first, character: 0 }, end: this.positionAt(this.model.getLine(last).end) };
    }

    positionAt(offset: number): EditorPosition {
        const { line, column } = this.model.positionAt(offset);

        return { line, character: column };
    }

    textInRange(range: EditorRange): string {
        return this.model.slice(this.offsetAt(range.start), this.offsetAt(range.end));
    }

    offsetAt(position: EditorPosition): number {
        return this.model.offsetAt({ line: Math.max(0, position.line), column: Math.max(0, position.character) });
    }

    onSave(listener: Listener): () => void {
        return subscribe(this.saves, listener);
    }

    onBlur(listener: Listener): () => void {
        return subscribe(this.blurs, listener);
    }

    revealLine(line: number, reveal: EditorReveal = 'center'): void {
        const bounds = this.model.getLine(this.clampLine(line));
        this.model.setSelections([{ anchor: bounds.start, head: bounds.start }]);
        this.view.revealOffset(bounds.start, reveal);
    }

    find(query: EditorFindQuery | null): void {
        this.view.setFind(query, true);
    }

    findStep(direction: 1 | -1): void {
        this.view.stepFind(direction);
    }

    replace(replacement: string, replaceOptions: EditorReplaceOptions = {}): boolean {
        const { find } = this.view;
        const match = find.currentMatch;

        if (this.view.blockedByReadOnly()) {
            return false;
        }

        if (find.activeQuery?.regex === true) {
            if (find.currentMark === null) {
                return false;
            }

            void find.replaceOne(replacement, replaceOptions.preserveCase === true, () => !this.disposed && !this.settings.readOnly);

            return true;
        }

        if (match === null) {
            return false;
        }

        // The next match is looked for after what was written, or a replacement that holds the query would find itself again.
        find.pendingAnchor = match.to;

        if (!this.model.replace(match, replacement, { preserveCase: replaceOptions.preserveCase })) {
            find.pendingAnchor = undefined;

            return false;
        }

        this.view.revealFind();
        this.view.render();

        return true;
    }

    replaceAll(replacement: string, options: EditorReplaceOptions = {}): number {
        const { find } = this.view;
        const query = find.activeQuery;

        if (query === null || find.state.noSelection === true || this.view.blockedByReadOnly()) {
            return 0;
        }

        try {
            const matches = find.completeMatches;

            if (matches !== null) {
                let characters = 0;

                for (const match of matches) {
                    characters += replacementText('', match, replacement, false, options.preserveCase, MAX_REPLACEMENT_CHARACTERS).length;

                    if (characters > MAX_REPLACEMENT_CHARACTERS) {
                        find.reportReplaceFailed('limit');

                        return 0;
                    }
                }

                const count = this.model.replaceMatches(matches, replacement, { preserveCase: options.preserveCase });
                find.reportReplaced(count);

                return count;
            }

            void this.replaceAllAsync(replacement, options);

            return 0;
        } catch (error) {
            find.reportReplaceFailed(error instanceof RangeError ? 'limit' : 'error');

            return 0;
        }
    }

    async replaceAllAsync(replacement: string, options: EditorReplaceOptions = {}): Promise<number> {
        const { find } = this.view;

        if (this.disposed || this.view.blockedByReadOnly() || find.activeQuery === null || find.state.noSelection) {
            return 0;
        }

        if (find.state.limited) {
            find.reportReplaceFailed('limit');

            return 0;
        }

        if (find.completeMatches !== null) {
            return this.replaceAll(replacement, options);
        }

        return find.replaceAll(replacement, options.preserveCase === true, () => !this.disposed && !this.settings.readOnly);
    }

    setReplacePreview(replacement: string | null, options: EditorReplaceOptions = {}): void {
        this.view.setReplacePreview(replacement, options.preserveCase === true);
    }

    selectFindMatches(): number {
        const { find } = this.view;
        const marks = find.matches;

        if (marks.length === 0) {
            return 0;
        }

        const current = find.current ?? marks.length - 1;
        const ordered = [...marks.slice(0, current), ...marks.slice(current + 1), marks[current]!];
        this.view.setFind(null, false);

        for (const mark of ordered) {
            this.view.ensureVisible(mark.from);
        }

        this.model.setSelections(ordered.map((mark) => ({ anchor: mark.from, head: mark.to })));
        this.view.revealCaret();

        return ordered.length;
    }

    findFromCursor(query: EditorFindQuery, direction: 1 | -1): boolean {
        if (query.text === '') {
            return false;
        }

        const { anchor, head } = this.model.getPrimary();
        const offset = direction === 1 ? Math.max(anchor, head) : Math.min(anchor, head);

        const reveal = (target: { from: number; to: number } | null): boolean => {
            if (target === null || this.disposed) {
                return false;
            }

            this.view.ensureVisible(target.from);
            this.model.setSelections([direction === 1 ? { anchor: target.from, head: target.to } : { anchor: target.to, head: target.from }]);
            this.view.revealCaret(target.from > head ? 'centerDown' : 'centerUp');

            return true;
        };

        if (query.regex) {
            const revision = this.model.getRevision();

            void this.view.find.nextFromCursor(query, offset, direction).then((target) => {
                const current = this.model.getPrimary();

                if (this.model.getRevision() === revision && current.anchor === anchor && current.head === head) {
                    reveal(target);
                }
            });

            return true;
        }

        try {
            return reveal(
                this.model.findNext(query.text, offset, {
                    caseSensitive: query.caseSensitive,
                    wholeWord: query.wholeWord,
                    backwards: direction === -1,
                    wrap: true
                })
            );
        } catch {
            return false;
        }
    }

    onFind(listener: (state: EditorFindState) => void): () => void {
        return this.view.onFind(listener);
    }

    endFind(): void {
        const mark = this.view.find.currentMark;
        this.view.setFind(null, false);

        if (mark) {
            this.view.ensureVisible(mark.from);
            this.model.setSelections([{ anchor: mark.from, head: mark.to }]);
            this.view.revealCaret();
        }
    }

    setWrap(wrap: boolean): void {
        if (wrap && !this.settings.wrap) {
            this.view.viewport.scrollLeft = 0;
        }

        this.applySetting('wrap', wrap);
    }

    setChangeMarks(marks: readonly EditorChangeMark[], layer?: string): void {
        this.view.setChangeMarks(marks, layer);
    }

    setAttributionMarks(marks: readonly EditorAttributionMark[]): void {
        this.view.setAttributionMarks(marks);
    }

    setLineHighlights(highlights: readonly EditorLineHighlight[]): void {
        this.view.setLineHighlights(highlights);
    }

    setLineLabels(labels: ((line: number) => string | null) | null): void {
        this.view.setLineLabels(labels);
    }

    setInputPopup(popup: EditorInputPopup | null): void {
        this.view.setInputPopup(popup);
    }

    announce(message: string): void {
        this.view.announce(message);
    }

    setMessages(messages: Partial<EditorMessages>): void {
        this.settings.messages = { ...this.settings.messages, ...messages };
        this.view.repaint();
    }

    setLineNumbers(labels: ((line: number) => string | null) | null): void {
        this.view.setLineNumbers(labels);
    }

    setLineTokens(tokens: ((line: number) => readonly LineToken[] | null | undefined) | null): void {
        this.grammarPreparation.pause(tokens !== null);
        this.view.setLineTokens(tokens);
    }

    renderCode(container: HTMLElement, text: string, options: EditorCodeBlockOptions = {}): void {
        this.view.renderCode(container, text, options);
    }

    setRemoteCursors(cursors: readonly EditorRemoteCursor[]): void {
        this.view.setRemoteCarets(cursors.map((cursor) => ({ id: cursor.id, name: cursor.name, color: cursor.color, at: this.offsetAt(cursor.position) })));
    }

    onChangeMarkHover(listener: (hover: EditorChangeMarkHover | null) => void): () => void {
        return this.view.onChangeMarkHover(listener);
    }

    onAttributionHover(listener: (hover: EditorAttributionHover | null) => void): () => void {
        return this.view.onAttributionHover(listener);
    }

    setWidgets(widgets: readonly EditorWidget[], owner: string = DEFAULT_WIDGET_OWNER): void {
        this.view.setBlockWidgets(
            owner,
            widgets.map((widget) => ({
                id: `widget:${owner}:${widget.id}`,
                at: this.offsetAt({ line: widget.line, character: 0 }),
                placement: widget.placement ?? 'below',
                height: widget.height,
                fixed: widget.fixed,
                render: (container: HTMLElement) => {
                    container.classList.add('se-widget');
                    widget.render(container);
                }
            }))
        );
    }

    setReplacements(replacements: readonly EditorReplacement[], owner: string = DEFAULT_WIDGET_OWNER): void {
        this.view.setReplacements(
            owner,
            replacements.map((replacement) => ({
                id: `replacement:${owner}:${replacement.id}`,
                from: this.offsetAt({ line: replacement.startLine, character: 0 }),
                to: this.model.getLine(Math.max(0, Math.min(replacement.endLine, this.model.getLineCount() - 1))).end,
                height: replacement.height,
                label: replacement.label,
                enterable: replacement.enterable,
                onReveal: replacement.onReveal === undefined ? undefined : () => replacement.onReveal!(),
                render: (container: HTMLElement) => {
                    container.classList.add('se-widget-replacement');
                    replacement.render(container);
                }
            }))
        );
    }

    setLineActions(actions: readonly EditorLineAction[], owner: string = DEFAULT_WIDGET_OWNER): void {
        this.view.setLineActions(
            owner,
            actions.map((action) => ({
                id: action.id,
                at: this.offsetAt({ line: action.line, character: 0 }),
                render: (container) => action.render(container)
            }))
        );
    }

    trackRange(range: EditorRange): EditorTrackedRange {
        const tracked = this.view.trackRange(this.offsetAt(range.start), this.offsetAt(range.end));

        return {
            get: () => {
                const offsets = tracked.get();

                return offsets === null ? null : { start: this.positionAt(offsets.from), end: this.positionAt(offsets.to) };
            },
            dispose: () => tracked.dispose()
        };
    }

    setCodeVision(rows: readonly EditorCodeVision[]): void {
        const current = new Map(rows.map((row) => [row.id, row]));
        const revisions = new Map<string, { signature: string; revision: number }>();

        for (const row of rows) {
            const signature = lensSignature(row.entries);
            const before = this.lensRevisions.get(row.id);

            revisions.set(row.id, {
                signature,
                revision: before === undefined || before.signature === signature ? (before?.revision ?? 0) : before.revision + 1
            });
        }

        this.lensRows = current;
        this.lensRevisions = revisions;

        this.view.setLenses(
            rows.map((row) => ({
                id: `lens:${row.id}`,
                at: this.indentOffsetOf(row.line),
                placement: 'above' as const,
                lens: true,
                revision: revisions.get(row.id)!.revision,
                render: (container: HTMLElement) =>
                    fillLens(container, row.entries, (id) => this.lensRows.get(row.id)?.entries.find((entry) => entry.id === id))
            }))
        );
    }

    /* Where the text of a line begins after its indentation, so a row sitting there stays with the declaration when something is typed in front of it. */
    private indentOffsetOf(line: number): number {
        const { start, text } = this.model.getLine(Math.max(0, Math.min(line, this.model.getLineCount() - 1)));

        return start + (/^[ \t]*/.exec(text)?.[0].length ?? 0);
    }

    setGutterAction(action: EditorGutterAction | null): void {
        this.view.setGutterAction(action);
    }

    onGutterAction(listener: (line: number) => void): () => void {
        return this.view.onGutterAction(listener);
    }

    setGutterMarkers(markers: readonly EditorGutterMarker[], owner: string = DEFAULT_WIDGET_OWNER): void {
        this.view.setGutterMarkers(owner, markers);
    }

    onGutterMarker(listener: (id: string) => void): () => void {
        return this.view.onGutterMarker(listener);
    }

    setBlocks(blocks: readonly EditorBlock[] | null): void {
        this.view.setBlocks(blocks);
    }

    onScope(listener: (scope: readonly EditorBlock[]) => void): () => void {
        return this.view.onScope(listener);
    }

    setGuides(guides: boolean): void {
        this.applySetting('guides', guides);
    }

    setStickyScroll(sticky: boolean): void {
        this.applySetting('stickyScroll', sticky);
    }

    setWhitespace(whitespace: boolean): void {
        this.applySetting('whitespace', whitespace);
    }

    setRightMargin(column: number | null): void {
        this.applySetting('rightMargin', column);
    }

    setFoldOutline(outline: EditorFoldOutline): void {
        this.applySetting('foldOutline', outline);
    }

    setLabel(label: string): void {
        this.applySetting('label', label);
    }

    setTodoWords(words: readonly string[]): void {
        this.settings.todoWords = [...words];
        this.view.applySettings();
    }

    setFoldHints(hints: EditorFoldHints | null): void {
        this.view.setFoldHints(hints === null ? null : this.foldHintsByOffset(hints));
    }

    setDeclarations(positions: readonly EditorPosition[] | null): void {
        this.view.setDeclarations(positions === null ? null : positions.map((position) => this.offsetAt(position)));
    }

    onNavigate(listener: (from: EditorPosition) => void): () => void {
        return this.controller.onNavigate((from) => listener(this.positionAt(from)));
    }

    hasFocus(): boolean {
        return this.view.focused;
    }

    setWordSources(source: (() => readonly string[]) | null): void {
        this.controller.setWordSources(source);
    }

    onCopy(listener: (copy: EditorCopy) => void): () => void {
        return this.controller.onCopy(listener);
    }

    paste(text: string, options?: EditorPasteOptions): boolean {
        return this.controller.pasteText(text, options);
    }

    private foldHintsByOffset(hints: EditorFoldHints): FoldHints {
        const lineOf = (line: number): { start: number; end: number } => this.model.getLine(Math.min(line, this.model.getLineCount() - 1));

        const within = (line: { start: number; end: number }, character: number): number => Math.min(line.end, line.start + Math.max(0, character));

        return {
            symbols: (hints.symbols ?? []).map((symbol) => ({
                from: this.offsetAt(symbol.range.start),
                to: this.offsetAt(symbol.range.end),
                body: symbol.body
            })),
            ranges: (hints.ranges ?? []).map((range) => {
                const first = lineOf(range.startLine);
                const last = lineOf(range.endLine);

                return {
                    from: first.start,
                    to: last.start,
                    ...(range.kind === undefined ? {} : { kind: range.kind }),
                    ...(range.startCharacter === undefined ? {} : { head: within(first, range.startCharacter) }),
                    ...(range.endCharacter === undefined ? {} : { tail: within(last, range.endCharacter) })
                };
            })
        };
    }

    setSmartKeys(keys: Partial<EditorSmartKeys>): void {
        this.settings.smartKeys = { ...this.settings.smartKeys, ...keys };
    }

    setIndentation(indentation: EditorIndentation): void {
        if (indentation.tabSize === this.settings.tabSize && indentation.insertSpaces === this.settings.insertSpaces) {
            return;
        }

        this.settings.tabSize = indentation.tabSize;
        this.settings.insertSpaces = indentation.insertSpaces;
        this.view.applySettings();
    }

    setTheme(theme: EditorTheme): void {
        if (theme !== this.theme) {
            this.theme = theme;
            this.loadTokenizer();
        }
    }

    refreshFont(): void {
        this.view.refreshFont();
    }

    setFontSize(size: number | null): void {
        const next = size === null || !Number.isFinite(size) ? null : clampFontSize(size, this.fontSizeRange);

        if (next !== this.fontSize) {
            this.fontSize = next;
            this.view.setFontSize(next);
        }
    }

    getFontSize(): number {
        return this.view.getFontSize();
    }

    onFontSizeChange(listener: (size: number | null) => void): () => void {
        return subscribe(this.fontSizes, listener);
    }

    /* Steps from the size on screen, so the first step from the page's size is one pixel away from it. */
    private zoom(step: -1 | 0 | 1): void {
        const before = this.fontSize;
        const current = this.view.getFontSize();

        // A page size outside the range must not make a step the other way.
        if (step !== 0 && Math.sign(clampFontSize(current + step, this.fontSizeRange) - current) !== step) {
            return;
        }

        this.setFontSize(step === 0 ? null : current + step);

        if (this.fontSize !== before) {
            emit(this.fontSizes, this.fontSize);
        }
    }

    setReadOnly(readOnly: boolean, reason?: string): void {
        this.settings.readOnlyReason = reason;
        this.applySetting('readOnly', readOnly);
    }

    isReadOnly(): boolean {
        return this.settings.readOnly;
    }

    placeAt(position: EditorPosition): EditorTextPlace {
        return placeAt(this.model, this, position, this.settings.language ?? 'plaintext');
    }

    postfixOperands(dot: EditorPosition): readonly EditorPostfixOperand[] {
        return postfixOperands(this.model, this, dot, this.settings.language ?? 'plaintext');
    }

    surroundShape(range: EditorRange): EditorSurroundShape | null {
        return surroundShape(this.model, this, range, this.settings.language ?? 'plaintext');
    }

    unwrapTargets(position: EditorPosition): readonly EditorUnwrapTarget[] {
        const unit = this.settings.insertSpaces ? ' '.repeat(this.settings.tabSize) : '\t';

        return unwrapTargets(this.model, this, position, this.settings.language ?? 'plaintext', unit);
    }

    runCommand(command: EditorRunCommand): boolean {
        return this.controller.command(command);
    }

    getFolds(): EditorFolds {
        return this.view.getFolds();
    }

    setFolds(folds: EditorFolds): void {
        this.view.replaceFolds(folds);
    }

    focus(): void {
        this.view.focus();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.grammarPreparation.dispose();
        this.changes.clear();
        this.textChanges.clear();
        this.carets.clear();
        this.saves.clear();
        this.blurs.clear();
        this.fontSizes.clear();
        this.subscription.dispose();
        this.controller.dispose();
        this.view.dispose();
    }

    private clampLine(line: number): number {
        return Math.min(Math.max(1, Math.trunc(line) || 1), this.model.getLineCount()) - 1;
    }
}

export function createSmartEditorEngine(engineOptions: SmartEditorEngineOptions): EditorEngine {
    return { mount: (element, options) => new SmartEditor(engineOptions, element, options) };
}
