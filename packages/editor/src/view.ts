import {
    type DocumentChange,
    type DocumentModel,
    type EditorSnapshot,
    type FoldHints,
    type FoldRole,
    type FoldingRange,
    indentationColumn,
    replacementText,
    type Selection as EditorSelection
} from '@adecore/editor-core';
import { type AttributedLines, AttributionRuns, colorValue, tintValue } from './attribution.ts';
import { visibleBidi } from './bidi.ts';
import { renderCodeBlock } from './code-block.ts';
import { FindController } from './find.ts';
import { offsetOfStop, xOfStop } from './geometry-stops.ts';
import {
    type BlockReplacement,
    type BlockWidget,
    EditorLayout,
    type FoldState,
    type LayoutRect,
    type LayoutRow,
    RIGHT_PADDING,
    type TextRow,
    subRowBand,
    type VerticalWindow
} from './layout.ts';
import { type Inlay } from './line-geometry.ts';
import { emit, subscribe } from './listeners.ts';
import { createMetrics, type EditorFont, readEditorFont } from './metrics.ts';
import { mapOffset, offsetMapper } from './offsets.ts';
import { Outline, scopeChain, type StickyPlacement, stickyCover, stickyPlacements, structuralEntries } from './outline.ts';
import { type OverviewSpan, overviewTicks, paintOverview } from './overview.ts';
import {
    paintCarets,
    paintGutter,
    paintOver,
    paintOverlays,
    paintRemoteCarets,
    paintSigns,
    paintSticky,
    type RemoteCaret,
    RowPainter,
    type StickyEntry,
    type WrapSign
} from './paint.ts';
import { easeOut, scrollDuration } from './scroll-animation.ts';
import { type ScrollKind, scrollPosition } from './scroll.ts';
import { createSearchClient, type EditorSearchClientOptions } from './search-client.ts';
import { overlayTokens, type SemanticSpan } from './semantic.ts';
import { TodoMarks } from './todos.ts';
import { TokenCache } from './tokens.ts';
import { mapTrackedRange } from './tracked-range.ts';
import type {
    EditorAttributionHover,
    EditorBlock,
    EditorChangeKind,
    EditorChangeMark,
    EditorChangeMarkHover,
    EditorCodeBlockOptions,
    EditorFindQuery,
    EditorFindState,
    EditorFoldOutline,
    EditorFoldRange,
    EditorFolds,
    EditorGutterAction,
    EditorGutterMarker,
    EditorHighlightKind,
    EditorInlayTarget,
    EditorInputPopup,
    EditorLineHighlight,
    EditorMarkerSeverity,
    EditorMessages,
    EditorRect,
    EditorSmartKeys,
    LineToken,
    LineTokenKind,
    LineTokenizer,
    ScopeColors
} from './types.ts';
import { zoomedFont } from './zoom.ts';

function sameRect(left: EditorRect, right: EditorRect): boolean {
    return left.left === right.left && left.top === right.top && left.right === right.right && left.bottom === right.bottom;
}

function closestElement(target: EventTarget | null, selector: string): HTMLElement | null {
    return (target as HTMLElement | null)?.closest?.<HTMLElement>(selector) ?? null;
}

function mapRange<Range extends { from: number; to: number }>(range: Range, map: (offset: number) => number): Range {
    return { ...range, from: map(range.from), to: map(range.to) };
}

function mapFoldHints(hints: FoldHints, map: (offset: number) => number): FoldHints {
    return {
        symbols: hints.symbols?.map((hint) => mapRange(hint, map)) ?? [],
        ranges:
            hints.ranges?.map((hint) => ({
                ...mapRange(hint, map),
                ...(hint.head === undefined ? {} : { head: map(hint.head) }),
                ...(hint.tail === undefined ? {} : { tail: map(hint.tail) })
            })) ?? []
    };
}

export interface ViewSettings {
    searchWorker?: EditorSearchClientOptions['workerFactory'];
    language: string | undefined;
    tabSize: number;
    insertSpaces: boolean;
    readOnly: boolean;
    readOnlyReason: string | undefined;
    wrap: boolean;
    smartKeys: EditorSmartKeys;
    messages: Partial<EditorMessages>;
    label: string;
    guides: boolean;
    brackets: boolean;
    whitespace: boolean;
    rightMargin: number | null;
    foldOutline: EditorFoldOutline;
    folding?: boolean;
    stickyScroll?: boolean;
    /* The words that mark a TODO comment; the default ones without them, none drawn with an empty list. */
    todoWords?: readonly string[];
}

/* The lines past the visible ones that are colored ahead of the scroll, and how long one slice of that work may take. */
const COLOR_MARGIN = 80;
const MIN_OVERSCAN = 400;
const COLOR_SLICE_MS = 8;
const FIRST_PAINT_MS = 12;
const FOLD_DELAY_MS = 300;
/* How much text one frame lexes to pair the brackets at the carets; a large document edited all over takes a few frames. */
const BRACKET_FRAME_LIMIT = 256 * 1024;

/* The space between the last character of a line and what the host puts after it. */
const LINE_ACTION_GAP = 28;
const NOTICE_MS = 3000;
/* Under this name the rows and the accessory of a suggestion stand beside those of the host's owners. */
const GHOST_OWNER = '__ghost';
const DEFAULT_HEIGHT = 400;
const DEFAULT_WIDTH = 800;
const FOLD_LIMIT = 2_000_000;
const MIN_GUTTER_WIDTH = 64;
const ATTRIBUTION_WIDTH = 3;
const ATTRIBUTION_REACH = 3;
/* The height of an agent's name over its caret, which the label's style in `editor.css` has too. */
const REMOTE_LABEL_HEIGHT = 18;
/* The caret stays solid this long after it moved, so holding an arrow key does not blink it between steps. */
const CARET_SOLID_MS = 500;
/* Selecting text marks its other occurrences, unless there are more than this many, which would be noise. */
const OCCURRENCE_LIMIT = 50;
const OCCURRENCE_TEXT_LIMIT = 1000;
/* How far the guides look for the lines around a blank one, and how far a scope's guide is followed from the caret. */
const GUIDE_SCAN_LINES = 100;
const GUIDE_RUN_LINES = 5000;
const STICKY_MAX_LINES = 5;
/* A view shows at most this share of its rows as sticky headers, so a small node keeps most of its text. */
const STICKY_ROW_SHARE = 4;

/* Fills an element of the host's; what it returns runs once, when the element is taken away. */
type HostMount = (container: HTMLElement) => (() => void) | void;

/* A range of lines that folds: the document's own, or one a person made of a selection. */
type ViewFold = Omit<FoldingRange, 'kind'> & { kind: FoldingRange['kind'] | 'custom' };

/* A zero-based line, and how far the top of the view is past where it starts, in pixels. */
interface LinePlace {
    readonly line: number;
    readonly offset: number;
}

/* Where an editor was opened, with the scroll position it was last put at and how far the content could scroll then. */
interface OpeningPlace {
    readonly place: LinePlace;
    asked: number;
    /* What the browser made of `asked`, which is less while the content is not tall enough yet. */
    scrollTop: number;
    range: number;
}

/* A mark the host asked for, such as every use of the name under the caret. */
interface Occurrence {
    from: number;
    to: number;
    kind?: EditorHighlightKind;
}

/* A stretch of text the language servers classified, anchored to offsets that follow the text through edits. */
interface ViewSemanticToken {
    from: number;
    to: number;
    scopes: readonly string[];
    within?: LineTokenKind;
}

/* A problem the host marked, anchored to offsets that follow the text through edits. */
interface ViewMarker {
    severity: EditorMarkerSeverity;
    from: number;
    to: number;
    unnecessary: boolean;
    deprecated: boolean;
    message?: string;
}

/*
 * What is drawn and where: the DOM of the editor, the layout under it, and the colors of its lines.
 * It never decides what a key does; `InputController` does, and asks this for where things are.
 */
export class EditorView {
    readonly root: HTMLElement;
    readonly viewport: HTMLElement;
    readonly input: HTMLTextAreaElement;
    readonly layout: EditorLayout;
    readonly find: FindController;
    readonly tokens: TokenCache;
    private readonly todos: TodoMarks;
    private readonly content: HTMLElement;
    private readonly gutter: HTMLElement;
    private readonly gutterLines: HTMLElement;
    private readonly overlays: HTMLElement;
    private readonly over: HTMLElement;
    private readonly carets: HTMLElement;
    private readonly remote: HTMLElement;
    private readonly actions: HTMLElement;
    private readonly preview: HTMLElement;
    private readonly signs: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly live: HTMLElement;
    private readonly sticky: HTMLElement;
    private readonly overview: HTMLElement;
    private readonly tickTip: HTMLElement;
    private readonly painter: RowPainter;
    private readonly document: Document;
    private readonly resizeObserver: ResizeObserver | undefined;
    private readonly blockObserver: ResizeObserver | undefined;
    private readonly subscription: { dispose(): void };
    private readonly findListeners = new Set<(state: EditorFindState) => void>();
    private readonly scopeListeners = new Set<(scope: readonly EditorBlock[]) => void>();
    private readonly viewListeners = new Set<() => void>();
    private readonly lineHeightListeners = new Set<() => void>();
    private announcedLineHeights = -1;
    private readonly gutterActionListeners = new Set<(line: number) => void>();
    private gutterAction: EditorGutterAction | null = null;
    private readonly gutterMarkerListeners = new Set<(id: string) => void>();
    private readonly gutterMarkers = new Map<string, readonly EditorGutterMarker[]>();
    private lineTokenProvider: ((line: number) => readonly LineToken[] | null | undefined) | null = null;
    private lineNumberProvider: ((line: number) => string | null) | null = null;
    private lineNumberLabels: (string | null)[] = [];
    private lineNumberRevision = -1;
    private lineNumberWidth = 0;
    private semantic: ViewSemanticToken[] = [];
    private scopeColors: ScopeColors | null = null;
    private semanticVersion = 0;
    private semanticIndex: { key: string; lines: Map<number, SemanticSpan[]> } | undefined;
    private readonly semanticLines = new Map<number, { base: readonly LineToken[]; signature: string; result: readonly LineToken[] }>();
    private markers: ViewMarker[] = [];
    private markerVersion = 0;
    private viewKey = '';
    private readonly hoverListeners = new Set<(offset: number | null) => void>();
    private hoverOffset: number | null = null;
    private readonly outline = new Outline();
    private stickyEntries: StickyEntry[] = [];
    private scopeKey = '';
    private readonly changeLayers = new Map<string, { kind: EditorChangeKind; from: number; to: number }[]>();
    private changeVersion = 0;

    private changeCache: {
        version: number;
        lines: Map<number, EditorChangeKind>;
        owners: Map<number, { kind: EditorChangeKind; layer: string; index: number }>;
        runs: { kind: EditorChangeKind; start: number; end: number }[];
    } | null = null;

    private readonly attribution = new AttributionRuns();
    private readonly highlights = new AttributionRuns();
    private remoteCarets: { id: string; name: string; color: string; at: number }[] = [];
    private remoteKey: string | null = null;
    /* The host's DOM after the last character of a line, by owner; `at` is the start of its line and follows the text through edits. */
    private readonly lineActions = new Map<string, { id: string; at: number; render: HostMount }[]>();
    private readonly actionElements = new Map<string, { element: HTMLElement; dispose: (() => void) | void }>();
    private readonly attributionListeners = new Set<(hover: EditorAttributionHover | null) => void>();
    private readonly changeListeners = new Set<(hover: EditorChangeMarkHover | null) => void>();
    private changeHover: EditorChangeMarkHover | null = null;
    private changePointer: { x: number; y: number } | null = null;
    private attributionHover: EditorAttributionHover | null = null;
    /* Where the pointer is in the gutter, so the bar under it is found again after the view scrolled or the text moved. */
    private attributionPointer: { x: number; y: number } | null = null;
    private readonly tracked = new Set<{ from: number; to: number; lost: boolean }>();
    private overviewKey = '';
    private gutterWidth = MIN_GUTTER_WIDTH;
    private frame: number | undefined;
    private caretTimer: ReturnType<typeof setTimeout> | undefined;
    private caretKey = '';
    private renderedScroll = { top: -1, left: -1 };
    /* Until the first scroll event and while nothing was drawn scrolled, the viewport is at the top without asking it: asking forces a layout of the whole page. */
    private everScrolled = false;
    /* Where the view was last drawn, scrolled or sent to, which is read without asking for layout. */
    private keptTop = 0;
    private renderOwed = false;
    /* While the editor is put in place on mounting, every render waits for the one after it. */
    private placing = false;
    /* A size the code is zoomed to, over the page's; null draws it at the page's. */
    private fontSize: number | null = null;
    private font: EditorFont;
    private layoutVersion = 0;
    private revision: number;
    private rendering = false;
    private frameGeometry: { top: number; left: number; width: number; height: number } | null = null;
    private disposed = false;
    /* The hints of each owner, in the order the owners set theirs. */
    private readonly inlays = new Map<string, readonly Inlay[]>();
    private readonly inlayHoverListeners = new Set<(target: EditorInlayTarget | null) => void>();
    private inlayHover: { id: string; part: number | null } | null = null;
    private inlayLink: { id: string; part: number | null } | null = null;
    private inlayLinkElement: HTMLElement | null = null;
    /* The host's widgets by owner, so one owner setting its rows never takes another's away. */
    private readonly blocks = new Map<string, BlockWidget[]>();
    private lenses: BlockWidget[] = [];
    private readonly replacements = new Map<string, BlockReplacement[]>();
    private occurrences: Occurrence[] = [];
    private hippieSource: { from: number; to: number } | null = null;
    private replacePreview: { text: string; preserveCase: boolean } | null = null;
    private dropCaret: number | null = null;
    private activeGuideCache: { key: string; guide: { column: number; first: number; last: number } | null } | undefined;
    /* Column mode: a drag or Shift with the arrows selects a box of columns, as Alt does for a drag. */
    columnMode = false;
    private scrollRun: { frame: number; from: { x: number; y: number }; to: { x: number; y: number }; start: number | null; duration: number } | null = null;
    private selectionOccurrenceCache: { key: string; ranges: readonly { from: number; to: number }[] } = { key: '', ranges: [] };
    private link: { from: number; to: number } | null = null;
    private composition: string | undefined;
    private ghost: { at: number; text: string; accessory: HostMount | undefined } | null = null;
    private ghostSerial = 0;
    private foldRanges: ViewFold[] = [];
    /* The folds made of a selection, which follow their text through edits. */
    private customFolds: { from: number; to: number }[] = [];
    private collapsed = new Set<number>();
    /* What a language server said about the folds, in offsets that follow the text through edits. */
    private foldHints: FoldHints | null = null;
    private declarations: number[] | null = null;
    /* The roles that fold by themselves while the file is as it was opened; null once a person edited or the file opened with folds of its own. */
    private defaultRoles: ReadonlySet<FoldRole> | null = null;
    /* The folds somebody already decided on, a person or the defaults, so a later answer of a server leaves them as they are. */
    private settled = new Set<number>();
    private foldTimer: ReturnType<typeof setTimeout> | undefined;
    private bracketTimer: ReturnType<typeof setTimeout> | undefined;
    private colorTimer: ReturnType<typeof setTimeout> | undefined;
    private noticeTimer: ReturnType<typeof setTimeout> | undefined;
    private liveTimer: ReturnType<typeof setTimeout> | undefined;
    private lineLabelProvider: ((line: number) => string | null) | null = null;
    private wrapWidth: number | null = null;
    /* The offset a click past the end of a wrapped visual line chose, which its caret is drawn at the end of that line for. */
    private rowEndCaret: number | null = null;
    /* The first line on screen as an offset and how far into its row the scroll is, so an edit above it does not move what is read. */
    private topAnchor: { offset: number; delta: number } | undefined;
    /* The line the editor was opened on, held until a scroll or an edit. */
    private opening: OpeningPlace | null = null;

    readonly model: DocumentModel;
    readonly settings: ViewSettings;

    constructor(container: HTMLElement, model: DocumentModel, settings: ViewSettings) {
        this.model = model;
        this.settings = settings;
        const document = container.ownerDocument;
        this.document = document;

        const make = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string): HTMLElementTagNameMap[Tag] => {
            const element = document.createElement(tag);
            element.className = className;

            return element;
        };

        this.root = make('div', 'se-editor');
        this.gutter = make('div', 'se-gutter');
        this.gutterLines = make('div', 'se-gutter-lines');
        this.gutter.append(this.gutterLines);
        this.viewport = make('div', 'se-viewport');
        this.content = make('div', 'se-content');
        this.overlays = make('div', 'se-overlays');
        const code = make('div', 'se-code');
        this.over = make('div', 'se-over');
        this.carets = make('div', 'se-carets');
        this.remote = make('div', 'se-remote');
        this.actions = make('div', 'se-actions');
        this.signs = make('div', 'se-signs');
        this.signs.setAttribute('aria-hidden', 'true');
        this.preview = make('div', 'se-preview');
        this.preview.setAttribute('aria-hidden', 'true');
        this.preview.hidden = true;

        for (const layer of [this.overlays, this.over, this.carets, this.remote]) {
            layer.setAttribute('aria-hidden', 'true');
        }

        code.setAttribute('aria-hidden', 'true');
        this.content.append(this.overlays, this.signs, code, this.over, this.carets, this.remote, this.actions, this.preview);
        // The gutter is in the scroller with the text and sticks to its left, so the browser moves both in the same frame.
        const scroller = make('div', 'se-scroller');
        // The pinned headers stick to the corner the same way, which keeps them still against the text while the browser scrolls.
        const stickyAnchor = make('div', 'se-sticky-anchor');
        this.sticky = make('div', 'se-sticky');
        stickyAnchor.append(this.sticky);
        scroller.append(stickyAnchor, this.gutter, this.content);
        this.viewport.append(scroller);
        this.input = make('textarea', 'se-input');
        this.input.wrap = 'off';
        this.input.spellcheck = false;

        for (const name of ['autocapitalize', 'autocomplete', 'autocorrect']) {
            this.input.setAttribute(name, 'off');
        }

        this.input.setAttribute('enterkeyhint', 'enter');
        this.input.setAttribute('inputmode', 'text');
        this.input.setAttribute('aria-multiline', 'true');
        this.sticky.setAttribute('aria-hidden', 'true');
        this.sticky.hidden = true;
        this.overview = make('div', 'se-overview');
        this.overview.setAttribute('aria-hidden', 'true');
        this.tickTip = make('div', 'se-tick-tip');
        this.tickTip.hidden = true;
        this.notice = make('div', 'se-notice');
        this.notice.setAttribute('role', 'status');
        this.notice.hidden = true;
        this.live = make('div', 'se-live');
        this.live.setAttribute('role', 'status');
        this.live.setAttribute('aria-live', 'polite');
        this.live.setAttribute('aria-atomic', 'true');
        this.root.append(this.viewport, this.overview, this.tickTip, this.input, this.notice, this.live);
        this.wireOverview();
        this.wireAttribution();
        container.append(this.root);

        this.font = readEditorFont(this.root);
        this.layout = new EditorLayout(model, createMetrics(this.font, settings.tabSize, document));

        this.find = new FindController(model, {
            createClient: () => (settings.searchWorker === undefined ? null : createSearchClient({ workerFactory: settings.searchWorker })),
            changed: (reveal) => {
                if (this.disposed) {
                    return;
                }

                this.announceFind();

                if (reveal) {
                    this.revealFind();
                }

                this.paintPreview();
                this.requestRender();
            }
        });

        this.tokens = new TokenCache({ getLineCount: () => model.getLineCount(), getLineText: (line) => model.getLine(line).text });
        this.todos = new TodoMarks(model, () => this.requestRender());
        const ResizeObserverClass = document.defaultView?.ResizeObserver;

        this.blockObserver = ResizeObserverClass
            ? new ResizeObserverClass((entries) => {
                  let changed = false;

                  this.anchorScroll(() => {
                      for (const entry of entries) {
                          const element = entry.target as HTMLElement;
                          changed = this.layout.setMeasuredHeight(element.dataset.rowKey!, element.getBoundingClientRect().height) || changed;
                      }
                  });

                  if (changed) {
                      this.render();
                  }
              })
            : undefined;

        this.resizeObserver = ResizeObserverClass ? new ResizeObserverClass(() => this.requestRender()) : undefined;
        this.resizeObserver?.observe(this.viewport);
        this.painter = new RowPainter(code, this.layout, this.blockObserver);
        this.revision = model.getRevision();
        this.subscription = model.subscribe((snapshot) => this.modelChanged(snapshot));
        this.applySettings();
        this.scheduleFolds();
    }

    /* Settings that are read off the page or off `settings` are applied again: after a change to either. */
    applySettings(): void {
        this.input.readOnly = this.settings.readOnly;
        this.input.setAttribute('aria-label', this.settings.label);
        this.root.dataset.readonly = String(this.settings.readOnly);
        this.root.dataset.wrap = String(this.settings.wrap);
        this.root.dataset.foldOutline = this.settings.foldOutline;
        this.todos.configure(this.settings.language, this.settings.todoWords);
        this.layoutVersion++;
        this.layout.configure({ metrics: createMetrics(this.font, this.settings.tabSize, this.document) });
        this.invalidate();
    }

    /* Words the gutter draws changed, not a metric: the lines keep their layout. */
    repaint(): void {
        this.invalidate();
    }

    refreshFont(): void {
        const style = this.root.style;
        style.removeProperty('--code-font-size');
        style.removeProperty('--code-line-height');
        const base = readEditorFont(this.root);
        this.font = this.fontSize === null ? base : zoomedFont(base, this.fontSize);

        // On the element itself, so everything the editor draws at the code's size follows, and the page's size stays the base.
        if (this.fontSize !== null) {
            style.setProperty('--code-font-size', `${this.font.size}px`);
            style.setProperty('--code-line-height', `${this.font.lineHeight}px`);
        }

        this.anchorScroll(() => this.applySettings());
    }

    /* Draws the code at a size of its own in whole pixels; null goes back to the page's. */
    setFontSize(size: number | null): void {
        this.fontSize = size;
        this.refreshFont();
    }

    getFontSize(): number {
        return this.font.size;
    }

    setTokenizer(tokenizer: LineTokenizer | null): void {
        this.tokens.setTokenizer(tokenizer);
        this.colorAhead();
        this.invalidate();
    }

    grammarChanged(): void {
        if (!this.disposed && this.lineTokenProvider === null && this.tokens.revalidate()) {
            this.colorAhead(true);
        }
    }

    setLineTokens(tokens: ((line: number) => readonly LineToken[] | null | undefined) | null): void {
        this.lineTokenProvider = tokens;
        clearTimeout(this.colorTimer);
        this.semanticLines.clear();
        this.layoutVersion++;
        this.invalidate();
    }

    setLineNumbers(labels: ((line: number) => string | null) | null): void {
        this.lineNumberProvider = labels;
        this.lineNumberRevision = -1;
        this.stickyEntries = [];
        this.invalidate();
    }

    private lineNumberLabel(line: number): string | null {
        return this.lineNumberProvider === null ? String(line + 1) : (this.lineNumberLabels[line] ?? null);
    }

    setInlays(owner: string, inlays: readonly Inlay[]): void {
        if (inlays.length === 0) {
            this.inlays.delete(owner);
        } else {
            this.inlays.set(
                owner,
                inlays.map((inlay) => ({
                    ...inlay,
                    text: inlay.text.replace(/[\r\n]/g, ' '),
                    ...(inlay.parts === undefined ? {} : { parts: inlay.parts.map((part) => part.replace(/[\r\n]/g, ' ')) })
                }))
            );
        }

        this.configureText();
    }

    setBlockWidgets(owner: string, blocks: readonly BlockWidget[]): void {
        if (blocks.length === 0) {
            this.blocks.delete(owner);
        } else {
            this.blocks.set(owner, [...blocks]);
        }

        this.anchorScroll(() => this.layout.configure({ blocks: this.allBlocks() }));
        this.invalidate();
    }

    /* Lines the host draws as a row of its own, by owner; where two owners claim the same line the owner that sorts first keeps it. */
    setReplacements(owner: string, replacements: readonly BlockReplacement[]): void {
        if (replacements.length === 0 && !this.replacements.has(owner)) {
            return;
        }

        if (replacements.length === 0) {
            this.replacements.delete(owner);
        } else {
            this.replacements.set(owner, [...replacements]);
        }

        this.anchorScroll(() => this.layout.configure({ replacements: this.allReplacements() }));
        this.invalidate();
    }

    private allReplacements(): BlockReplacement[] {
        return [...this.replacements.keys()].sort().flatMap((owner) => this.replacements.get(owner)!);
    }

    /* The quiet rows above declarations: kept apart from the host's widgets, so setting one kind never takes the other away. */
    setLenses(lenses: readonly BlockWidget[]): void {
        this.lenses = [...lenses];
        this.anchorScroll(() => this.layout.configure({ blocks: this.allBlocks() }));
        this.invalidate();
    }

    /* Rows under the same line go by owner name and then by the order the owner gave them, so they never swap places when another owner sets its own. */
    private allBlocks(): BlockWidget[] {
        const owners = [...this.blocks.keys()].sort();

        return [...owners.flatMap((owner) => this.blocks.get(owner)!), ...this.lenses];
    }

    setOccurrences(occurrences: readonly Occurrence[]): void {
        if (occurrences.length === 0 && this.occurrences.length === 0) {
            return;
        }

        this.occurrences = [...occurrences];
        this.render();
    }

    /* The word Hippie completion took from this document, shown until the next key or edit; null takes the mark away. */
    setHippieSource(range: { from: number; to: number } | null): void {
        if (range === null && this.hippieSource === null) {
            return;
        }

        this.hippieSource = range;
        this.render();
    }

    /* A name underlined as a link a press follows, with the pointer to match; null takes it away. */
    setLink(link: { from: number; to: number } | null): void {
        this.link = link;
        this.content.classList.toggle('se-content-link', link !== null);
        this.render();
    }

    /* What the language servers classified, drawn over the grammar's colors; null takes it away. */
    setSemanticTokens(tokens: readonly ViewSemanticToken[] | null): void {
        this.semantic = tokens === null ? [] : [...tokens];
        this.semanticVersion++;
        this.invalidate();
    }

    /* How the current theme draws a scope; without it the classification has no colors to draw in. */
    setScopeColors(colors: ScopeColors | null): void {
        this.scopeColors = colors;
        this.semanticVersion++;
        this.semanticLines.clear();
        this.invalidate();
    }

    /* The colors of a line with its TODOs drawn over them, the same object for as long as nothing under them changed. */
    private styledTokensOf(line: number): readonly LineToken[] | null {
        return this.todos.styled(line, this.semanticTokensOf(line));
    }

    /* The grammar's colors of a line with the servers' laid over them, the same object for as long as neither changed. */
    private semanticTokensOf(line: number): readonly LineToken[] | null {
        const base = this.lineTokenProvider === null ? this.tokens.tokensOf(line) : (this.lineTokenProvider(line) ?? null);

        if (base === null || this.semantic.length === 0 || this.scopeColors === null) {
            return base;
        }

        const spans = this.semanticSpans().get(line);

        if (spans === undefined) {
            return base;
        }

        const signature = spans.map((span) => `${span.from}:${span.to}:${span.color}:${span.fontStyle}:${span.within ?? ''}`).join('|');
        const cached = this.semanticLines.get(line);

        if (cached?.base === base && cached.signature === signature) {
            return cached.result;
        }

        if (this.semanticLines.size > 600) {
            this.semanticLines.clear();
        }

        const result = overlayTokens(base, spans);
        this.semanticLines.set(line, { base, signature, result });

        return result;
    }

    private semanticSpans(): Map<number, SemanticSpan[]> {
        const key = `${this.revision}|${this.semanticVersion}`;

        if (this.semanticIndex?.key === key) {
            return this.semanticIndex.lines;
        }

        const lines = new Map<number, SemanticSpan[]>();
        const colors = this.scopeColors;

        for (const token of this.semantic) {
            const style = colors?.(token.scopes);

            if (style === undefined || token.to <= token.from) {
                continue;
            }

            const line = this.model.positionAt(token.from).line;
            const { start, end } = this.model.getLine(line);

            if (token.to > end) {
                continue;
            }

            const list = lines.get(line) ?? [];
            list.push({ from: token.from - start, to: token.to - start, color: style.color, fontStyle: style.fontStyle, within: token.within });
            lines.set(line, list);
        }

        for (const list of lines.values()) {
            list.sort((left, right) => left.from - right.from);
        }

        this.semanticIndex = { key, lines };

        return lines;
    }

    setMarkers(markers: readonly ViewMarker[]): void {
        this.markers = [...markers];
        this.markerVersion++;
        this.invalidate();
    }

    /* What an input method has composed so far, drawn at the caret and not yet in the document. */
    setComposition(text: string | undefined): void {
        this.composition = text;
        this.configureText();
    }

    notify(message: string): void {
        this.notice.textContent = message;
        this.notice.hidden = false;
        clearTimeout(this.noticeTimer);

        this.noticeTimer = setTimeout(() => {
            this.notice.hidden = true;
        }, NOTICE_MS);
    }

    /* Tells a person why nothing happened, when the editor is read only and has said why. */
    blockedByReadOnly(): boolean {
        if (!this.settings.readOnly) {
            return false;
        }

        if (this.settings.readOnlyReason) {
            this.notify(this.settings.readOnlyReason);
        }

        return true;
    }

    private foldName(line: number, collapsed: boolean): string {
        const template =
            (collapsed ? this.settings.messages.unfold : this.settings.messages.fold) ??
            (collapsed ? 'Unfold lines {start} to {end}' : 'Fold lines {start} to {end}');

        const end = this.foldAt(line)?.endLine ?? line;

        return template.replace('{start}', String(line + 1)).replace('{end}', String(end + 1));
    }

    /* A new child each time, since a region only speaks what is added to it and a repeated sentence would otherwise stay silent. */
    announce(message: string): void {
        const sentence = this.document.createElement('span');
        sentence.textContent = message;
        this.live.replaceChildren(sentence);
        clearTimeout(this.liveTimer);
        this.liveTimer = setTimeout(() => this.live.replaceChildren(), NOTICE_MS);
    }

    setInputPopup(popup: EditorInputPopup | null): void {
        if (popup === null) {
            for (const name of ['aria-expanded', 'aria-controls', 'aria-autocomplete', 'aria-activedescendant']) {
                this.input.removeAttribute(name);
            }

            return;
        }

        this.input.setAttribute('aria-expanded', 'true');
        this.input.setAttribute('aria-autocomplete', 'list');
        this.input.setAttribute('aria-controls', popup.controls);

        if (popup.activeDescendant === undefined) {
            this.input.removeAttribute('aria-activedescendant');
        } else {
            this.input.setAttribute('aria-activedescendant', popup.activeDescendant);
        }
    }

    setLineLabels(labels: ((line: number) => string | null) | null): void {
        this.lineLabelProvider = labels;
        this.invalidate();
    }

    get gutterElement(): HTMLElement {
        return this.gutter;
    }

    get stickyElement(): HTMLElement {
        return this.sticky;
    }

    focus(): void {
        this.input.focus({ preventScroll: true });
    }

    get focused(): boolean {
        return this.document.activeElement === this.input;
    }

    get contentHeight(): number {
        return this.layout.height + Math.max(0, (this.viewport.offsetHeight ?? 0) - (this.viewport.clientHeight ?? 0));
    }

    get viewportHeight(): number {
        return this.clientHeight || DEFAULT_HEIGHT;
    }

    /* Read once at the start of a render: a read after the first write of the frame makes the browser lay the page out again. */
    private get scrollTop(): number {
        return this.frameGeometry?.top ?? this.viewport.scrollTop;
    }

    private get scrollLeft(): number {
        return this.frameGeometry?.left ?? this.viewport.scrollLeft;
    }

    private get clientWidth(): number {
        return this.frameGeometry?.width ?? this.viewport.clientWidth;
    }

    private get clientHeight(): number {
        return this.frameGeometry?.height ?? this.viewport.clientHeight;
    }

    /* A viewport of rows on each side, so a fling the compositor runs ahead of this thread still lands on drawn rows. */
    private get overscan(): number {
        return Math.max(MIN_OVERSCAN, this.viewportHeight);
    }

    /* The width the text has, which is what the viewport has left of the gutter. */
    private get viewportWidth(): number {
        return Math.max(1, (this.clientWidth || DEFAULT_WIDTH) - this.gutterWidth);
    }

    private modelChanged(snapshot: EditorSnapshot): void {
        if (snapshot.revision !== this.revision) {
            this.cancelScroll();
            this.revision = snapshot.revision;
            this.defaultRoles = null;
            this.opening = null;
            this.rowEndCaret = null;
            this.hoverOffset = null;
            const batches = snapshot.changes ?? [];

            const dropsGhost = this.ghost !== null && batches.length > 0;

            // Its rows leave in the one configure below: the layout must not measure the new text before it hears of the changes.
            if (dropsGhost) {
                this.ghost = null;
                this.blocks.delete(GHOST_OWNER);
            }

            for (const changes of batches) {
                this.followEdit(changes);
            }

            this.foldRanges = this.mappedFolds(batches);
            this.semanticVersion++;
            this.markerVersion++;
            const anchor = this.topAnchor;
            this.occurrences = [];
            this.hippieSource = null;
            this.link = null;
            this.content.classList.remove('se-content-link');
            this.outline.edited(batches);
            this.changeVersion++;
            this.tokens.edited(batches, (offset) => this.model.positionAt(offset).line);

            this.layout.configure({
                textChanged: true,
                changes: batches,
                inlays: this.displayedInlays(),
                blocks: this.allBlocks(),
                folds: this.foldStates(),
                replacements: this.allReplacements()
            });

            if (anchor && this.viewport.scrollTop > 0) {
                let offset = anchor.offset;

                for (const changes of batches) {
                    offset = mapOffset(offset, changes);
                }

                this.moveTop(Math.max(0, this.layout.rowForLine(this.model.positionAt(offset).line).top + anchor.delta));
                // The next edit can come before a render reads the anchor again.
                this.topAnchor = { offset, delta: anchor.delta };
            }

            if (dropsGhost) {
                this.setLineActions(GHOST_OWNER, []);
            }

            this.find.refresh();
            this.announceFind();
            this.scheduleFolds();
            this.todos.schedule();
            this.colorAhead(true);
        }

        if (this.rowEndCaret !== null && this.model.getPrimary().head !== this.rowEndCaret) {
            this.rowEndCaret = null;
        }

        this.requestRender();
    }

    /* Moves everything anchored to an offset along with one batch of changes. */
    private followEdit(changes: readonly DocumentChange[]): void {
        const map = offsetMapper(changes);

        for (const [owner, inlays] of this.inlays) {
            this.inlays.set(
                owner,
                inlays.map((inlay) => ({ ...inlay, at: map(inlay.at) }))
            );
        }

        for (const [owner, blocks] of this.blocks) {
            this.blocks.set(
                owner,
                blocks.map((block) => ({ ...block, at: map(block.at) }))
            );
        }

        this.lenses = this.lenses.map((lens) => ({ ...lens, at: map(lens.at) }));

        for (const [owner, entries] of this.replacements) {
            this.replacements.set(
                owner,
                entries.map((entry) => ({ ...entry, from: map(entry.from), to: map(entry.to) }))
            );
        }

        this.collapsed = new Set([...this.collapsed].map((anchor) => map(anchor)));
        this.settled = new Set([...this.settled].map((anchor) => map(anchor)));

        if (this.foldHints !== null) {
            this.foldHints = mapFoldHints(this.foldHints, map);
        }

        if (this.declarations !== null) {
            this.declarations = this.declarations.map((offset) => map(offset));
        }

        this.customFolds = this.customFolds.map((fold) => mapRange(fold, map));
        this.find.mapBounds(changes);

        for (const [layer, marks] of this.changeLayers) {
            this.changeLayers.set(
                layer,
                marks.map((mark) => mapRange(mark, map))
            );
        }

        this.markers = this.markers.map((marker) => mapRange(marker, map));
        this.mapTracked(changes);
        this.attribution.map(map);
        this.highlights.map(map);
        this.remoteCarets = this.remoteCarets.map((caret) => ({ ...caret, at: map(caret.at) }));

        for (const [owner, entries] of this.lineActions) {
            this.lineActions.set(
                owner,
                entries.map((entry) => ({ ...entry, at: map(entry.at) }))
            );
        }

        this.semantic = this.semantic.map((token) => mapRange(token, map));
    }

    private mapTracked(changes: readonly DocumentChange[]): void {
        for (const entry of this.tracked) {
            const mapped = mapTrackedRange(entry.from, entry.to, changes);

            if (mapped === null) {
                entry.lost = true;
                this.tracked.delete(entry);
            } else {
                entry.from = mapped.from;
                entry.to = mapped.to;
            }
        }
    }

    /* A range that follows the text through edits and is lost once one touches it; see `mapTrackedRange`. */
    trackRange(from: number, to: number): { get(): { from: number; to: number } | null; dispose(): void } {
        const entry = { from, to, lost: false };
        this.tracked.add(entry);

        return {
            get: () => (entry.lost ? null : { from: entry.from, to: entry.to }),
            dispose: () => {
                entry.lost = true;
                this.tracked.delete(entry);
            }
        };
    }

    /* The ranges follow the text until the next read of the document, so a fold above an edit stays closed meanwhile. */
    private mappedFolds(batches: readonly (readonly DocumentChange[])[]): ViewFold[] {
        const mappers = batches.map(offsetMapper);
        const mapped: ViewFold[] = [];

        for (const range of this.foldRanges) {
            let from = range.from;
            let to = range.to;

            for (const map of mappers) {
                from = map(from);
                to = map(to);
            }

            const startLine = this.model.positionAt(from).line;
            const endLine = this.model.positionAt(to).line;

            if (endLine > startLine) {
                mapped.push({ ...range, from, to, startLine, endLine });
            }
        }

        return mapped;
    }

    private displayedInlays(): Inlay[] {
        const hints = [...this.inlays.values()].flat();

        const inlays = this.composition
            ? [...hints, { id: '__composition', at: this.model.getPrimary().head, text: this.composition, composition: true }]
            : hints;

        const [first = ''] = this.ghost?.text.split(/\r?\n/) ?? [];

        return this.ghost === null || first === '' ? inlays : [...inlays, { id: GHOST_OWNER, at: this.ghost.at, text: first, ghost: true }];
    }

    /* A suggestion after the caret: its first line in the text, the rest in rows under the line, and the host's accessory after the first line. */
    setGhost(ghost: { at: number; text: string; accessory: HostMount | undefined } | null): void {
        this.ghost = ghost === null || ghost.text === '' ? null : ghost;
        this.layoutGhostParts();
        this.configureText();
    }

    private layoutGhostParts(): void {
        const ghost = this.ghost;
        const [, ...rest] = ghost?.text.split(/\r?\n/) ?? [];

        this.setBlockWidgets(
            GHOST_OWNER,
            ghost === null || rest.length === 0
                ? []
                : [
                      {
                          id: GHOST_OWNER,
                          at: ghost.at,
                          placement: 'below',
                          height: rest.length * this.layout.metrics.lineHeight,
                          render: (container) => {
                              container.classList.add('se-widget', 'se-ghost-rows');
                              renderCodeBlock(container, visibleBidi(rest.join('\n')), null, this.settings.tabSize, {});
                          }
                      }
                  ]
        );

        this.setLineActions(
            GHOST_OWNER,
            ghost?.accessory === undefined
                ? []
                : [
                      {
                          id: `ghost-${++this.ghostSerial}`,
                          at: ghost.at,
                          render: (container) => {
                              container.classList.add('se-ghost-accessory');

                              return ghost.accessory?.(container);
                          }
                      }
                  ]
        );
    }

    private configureText(): void {
        this.layoutVersion++;
        this.layout.configure({ inlays: this.displayedInlays() });
        this.render();
    }

    private foldStates(): FoldState[] {
        return this.foldRanges.map((range) => {
            const collapsed = this.collapsed.has(range.from);

            return {
                startLine: range.startLine,
                endLine: range.endLine,
                collapsed,
                closer: collapsed ? this.closerOf(range) : undefined,
                head: collapsed ? this.headOf(range) : undefined
            };
        });
    }

    /* The folds of the document, a moment after the last edit since they read all of it. */
    private scheduleFolds(): void {
        clearTimeout(this.foldTimer);

        if (this.settings.folding === false) {
            return;
        }

        this.foldTimer = setTimeout(() => this.refreshFolds(), FOLD_DELAY_MS);
    }

    /* Reads the folds off the document now, which otherwise waits for a pause in editing. */
    refreshFolds(): void {
        clearTimeout(this.foldTimer);

        if (this.disposed || this.settings.folding === false) {
            return;
        }

        const ranges = this.structureRanges();

        this.foldRanges = this.withCustomFolds(ranges);

        this.outline.setStructure(
            structuralEntries(
                ranges,
                this.model,
                (from, to) => this.model.slice(from, to),
                (offset) => this.model.matchBracket(offset, this.settings.language)?.mate
            )
        );

        const anchors = new Set(this.foldRanges.map((range) => range.from));
        this.collapsed = new Set([...this.collapsed].filter((anchor) => anchors.has(anchor)));
        this.refoldLayout();
    }

    /* The folding ranges the document has now, a server's included, whether or not the folds are drawn. */
    structureRanges(): FoldingRange[] {
        if (this.model.getLength() > FOLD_LIMIT) {
            return [];
        }

        return this.model.getFoldingRanges({
            indentation: /^(python|py|yaml|yml)$/.test(this.settings.language ?? ''),
            tabSize: this.settings.tabSize,
            ...(this.settings.language === undefined ? {} : { language: this.settings.language }),
            ...(this.foldHints === null ? {} : { hints: this.foldHints })
        });
    }

    /* The folds a person made of a selection, which the document's own structure does not know, among the ones it does. */
    private withCustomFolds(ranges: readonly FoldingRange[]): ViewFold[] {
        const custom = this.customFolds.flatMap((fold): ViewFold[] => {
            const startLine = this.model.positionAt(fold.from).line;
            const endLine = this.model.positionAt(fold.to).line;

            return endLine > startLine ? [{ startLine, endLine, from: fold.from, to: fold.to, kind: 'custom' }] : [];
        });

        return [...ranges, ...custom].sort((left, right) => left.startLine - right.startLine || right.endLine - left.endLine);
    }

    private headOf(range: ViewFold): number | undefined {
        if (range.kind === 'imports' || range.role === 'imports') {
            const line = this.model.getLine(range.startLine);
            const keyword = /^\s*(?:import|from|use|using)\b/.exec(line.text);

            return keyword === null ? range.head : line.start + keyword[0].length;
        }

        if (range.kind === 'comment') {
            return range.from + (this.model.slice(range.from, range.from + 3) === '/**' ? 3 : 2);
        }

        if (range.kind === 'bracket') {
            return range.from + 1;
        }

        return range.head;
    }

    /* Known syntax stays visible even when a server's range hides its delimiters. */
    private closerOf(range: ViewFold): number | undefined {
        if (range.kind === 'imports' || range.role === 'imports') {
            const line = this.model.getLine(range.endLine);
            const terminator = /;[\t ]*$/.exec(line.text);

            return terminator === null ? undefined : line.start + terminator.index;
        }

        if (range.kind === 'comment') {
            return range.to - 2;
        }

        if (range.kind !== 'bracket') {
            return range.tail;
        }

        const lineStart = this.model.getLine(range.endLine).start;
        let start = range.to - 1;

        while (start > lineStart && /[)\]}]/.test(this.model.slice(start - 1, start))) {
            start--;
        }

        return start;
    }

    /* The range a collapsed or collapsible line starts, outermost first. */
    private foldAt(line: number): ViewFold | undefined {
        return this.foldRanges.find((range) => range.startLine === line);
    }

    /* The range that starts on a line when it is the only one, as the platform's fold commands read a line. */
    private soleFoldAt(line: number): ViewFold | undefined {
        const starting = this.foldRanges.filter((range) => range.startLine === line);

        return starting.length === 1 ? starting[0] : undefined;
    }

    /* The ranges an offset is in or at the edge of, the innermost first. */
    private foldsAt(offset: number): ViewFold[] {
        return this.foldRanges.filter((range) => range.from <= offset && offset <= range.to).sort((left, right) => right.from - left.from);
    }

    private isCollapsed(range: ViewFold): boolean {
        return this.collapsed.has(range.from);
    }

    private setCollapsed(range: ViewFold, collapse: boolean): void {
        this.settled.add(range.from);

        if (collapse) {
            this.collapsed.add(range.from);
        } else {
            this.collapsed.delete(range.from);
        }
    }

    /* A click on a line's control: the outermost range there folds, and unfolding opens every range that starts there. */
    toggleFold(line: number, collapse?: boolean): boolean {
        const range = this.foldAt(line);

        if (!range) {
            return false;
        }

        const next = collapse ?? !this.foldRanges.some((candidate) => candidate.startLine === line && this.isCollapsed(candidate));

        for (const candidate of this.foldRanges) {
            if (candidate.startLine === line && (next ? candidate === range : true)) {
                this.setCollapsed(candidate, next);
            }
        }

        this.refoldLayout();

        return true;
    }

    /* Folds, at every caret, the range that starts on its line, or else the innermost open range around it. */
    collapseRegion(): void {
        // All read before any folds, so two carets in one range do not fold the range around it too.
        const targets = this.model.getSelections().map((caret) => {
            const range = this.soleFoldAt(this.model.positionAt(caret.head).line);

            return range !== undefined && !this.isCollapsed(range) ? range : this.foldsAt(caret.head).find((candidate) => !this.isCollapsed(candidate));
        });

        for (const range of targets) {
            if (range !== undefined) {
                this.setCollapsed(range, true);
            }
        }

        this.refoldLayout();
    }

    /* Opens, at every caret, the range that starts on its line when it is folded, or else the outermost folded range around it. */
    expandRegion(): void {
        for (const caret of this.model.getSelections()) {
            const range = this.soleFoldAt(this.model.positionAt(caret.head).line);

            if (range !== undefined && this.isCollapsed(range)) {
                this.setCollapsed(range, false);
            } else {
                const closed = this.foldsAt(caret.head).findLast((candidate) => this.isCollapsed(candidate));

                if (closed !== undefined) {
                    this.setCollapsed(closed, false);
                }
            }
        }

        this.refoldLayout();
    }

    /* The range at the primary caret and every range inside it, to be folded or opened together. */
    private foldTreeAtCaret(collapse: boolean): ViewFold[] {
        const head = this.model.getPrimary().head;
        let root = this.soleFoldAt(this.model.positionAt(head).line);

        if (root === undefined || (collapse && this.isCollapsed(root))) {
            root = this.foldsAt(head).find((candidate) => !this.isCollapsed(candidate) === collapse);
        }

        return root === undefined ? [] : this.foldRanges.filter((range) => root.from <= range.from && range.to <= root.to);
    }

    collapseRecursively(): void {
        for (const range of this.foldTreeAtCaret(true)) {
            this.setCollapsed(range, true);
        }

        this.refoldLayout();
    }

    expandRecursively(): void {
        for (const range of this.foldTreeAtCaret(false)) {
            this.setCollapsed(range, false);
        }

        this.refoldLayout();
    }

    /* Folds or opens every range, or the ones inside the selection when it holds any. */
    foldAll(collapse: boolean): void {
        const { anchor, head } = this.model.getPrimary();
        const from = Math.min(anchor, head);
        const to = Math.max(anchor, head);
        const inside = from === to ? [] : this.foldRanges.filter((range) => from <= range.from && range.to <= to);

        for (const range of inside.length > 0 ? inside : this.foldRanges) {
            this.setCollapsed(range, collapse);
        }

        this.refoldLayout();
    }

    /*
     * Folds the lines of the selection under its first line, with a chip, or takes a fold of the same lines
     * away. With nothing selected it takes away the fold around the caret that a selection made, or opens
     * and closes one of the document's own. A selection inside one line has no line to fold.
     */
    foldSelection(): void {
        if (this.settings.folding === false) {
            return;
        }

        const { anchor, head } = this.model.getPrimary();
        let from = Math.min(anchor, head);
        let to = Math.max(anchor, head);

        if (from === to) {
            const around = this.foldsAt(head)[0];

            if (around?.kind === 'custom') {
                this.customFolds = this.customFolds.filter((fold) => fold.from !== around.from);
                this.collapsed.delete(around.from);
            } else if (around !== undefined) {
                this.setCollapsed(around, !this.isCollapsed(around));
            }

            this.refreshFolds();

            return;
        }

        if (this.model.slice(to - 1, to) === '\n') {
            to--;
        }

        const startLine = this.model.positionAt(from).line;

        if (this.model.positionAt(to).line <= startLine) {
            return;
        }

        from = this.model.getLine(startLine).start;
        const existing = this.foldRanges.find((range) => range.kind === 'custom' && range.from === from && range.to === to);

        if (existing !== undefined) {
            this.customFolds = this.customFolds.filter((fold) => fold.from !== from);
            this.collapsed.delete(from);
        } else {
            this.customFolds = [...this.customFolds, { from, to }];
            this.collapsed.add(from);
        }

        this.refreshFolds();
    }

    /* The lines that are folded and the ones a selection folded, for a host that opens the file again where it left it. */
    getFolds(): EditorFolds {
        const lines = (range: ViewFold): EditorFoldRange => ({ startLine: range.startLine, endLine: range.endLine });

        return {
            collapsed: this.foldRanges.filter((range) => this.isCollapsed(range)).map(lines),
            custom: this.foldRanges.filter((range) => range.kind === 'custom').map(lines)
        };
    }

    /* Puts these folds in place of every fold there is, the ones a person made included, which `getFolds` hands back later. */
    replaceFolds(state: EditorFolds): void {
        this.collapsed.clear();
        this.restoreFolds(state);
    }

    /*
     * Folds the lines a host remembers, those that still start a range of the same lines or else any range
     * at their first line, after the ranges are read. Without a memory the roles in `defaults` fold, which
     * is what a file opens as the first time, and again as a language server names more of them.
     */
    restoreFolds(state: EditorFolds | null, defaults: readonly FoldRole[] = []): void {
        if (this.settings.folding === false) {
            return;
        }

        const last = this.model.getLineCount() - 1;

        if (state !== null) {
            this.customFolds = state.custom
                .filter((fold) => fold.startLine < fold.endLine && fold.endLine <= last)
                .map((fold) => ({ from: this.model.getLine(fold.startLine).start, to: this.model.getLine(fold.endLine).end }));
        }

        this.refreshFolds();
        this.defaultRoles = state === null && defaults.length > 0 ? new Set(defaults) : null;

        for (const remembered of state?.collapsed ?? []) {
            const match =
                this.foldRanges.find((range) => range.startLine === remembered.startLine && range.endLine === remembered.endLine) ??
                this.foldRanges.find((range) => range.startLine === remembered.startLine);

            if (match !== undefined) {
                this.setCollapsed(match, true);
            }
        }

        this.applyFoldDefaults();
        this.refoldLayout();
    }

    /* The places Method Up and Down stop at; they follow their text through edits until set again, and null goes back to the editor's own reading. */
    setDeclarations(offsets: readonly number[] | null): void {
        this.declarations = offsets === null ? null : [...new Set(offsets)].sort((left, right) => left - right);
    }

    private methodStops(): number[] {
        if (this.declarations !== null) {
            return this.declarations;
        }

        const sections = this.foldRanges.filter((range) => range.kind === 'section').map((range) => this.model.getLine(range.startLine).start);

        return [...new Set([...this.outline.declarationStops(this.model), ...sections])].sort((left, right) => left - right);
    }

    /* Moves the one caret to the first line of the next or previous change mark, of any layer. False when there is none. */
    goToChange(direction: -1 | 1): boolean {
        const line = this.model.positionAt(this.model.getPrimary().head).line;
        const { runs } = this.resolvedChanges();

        // A run the caret is in is where it already is; a deleted run is the line its mark sits on.
        const target = direction === 1 ? runs.find((run) => run.start > line) : runs.findLast((run) => (run.kind === 'deleted' ? run.start : run.end) < line);

        if (target === undefined) {
            return false;
        }

        const offset = this.model.getLine(Math.min(target.start, this.model.getLineCount() - 1)).start;
        this.model.setSelections([{ anchor: offset, head: offset }]);
        this.revealOffset(offset, 'center');

        return true;
    }

    /* Moves the one caret to the previous or next declaration on another line. False when there is none. */
    goToMethod(direction: -1 | 1): boolean {
        // The structure is read after a pause in typing, so a press right after an edit reads it now.
        if (this.declarations === null) {
            this.refreshFolds();
        }

        const line = this.model.positionAt(this.model.getPrimary().head).line;
        const stops = this.methodStops();

        const target =
            direction === 1
                ? stops.find((offset) => this.model.positionAt(offset).line > line)
                : stops.findLast((offset) => this.model.positionAt(offset).line < line);

        if (target === undefined) {
            return false;
        }

        this.model.setSelections([{ anchor: target, head: target }]);
        this.revealOffset(target, direction === 1 ? 'centerDown' : 'centerUp');

        return true;
    }

    /* Hands over what a language server knows about the folds; null forgets it. The defaults fold what the answer names, once. */
    setFoldHints(hints: FoldHints | null): void {
        this.foldHints = hints;
        this.refreshFolds();
        this.applyFoldDefaults();
        this.refoldLayout();
    }

    /* Folds the ranges whose role is a default, except a range somebody decided on or one that has the caret or a selection in it. */
    private applyFoldDefaults(): void {
        const roles = this.defaultRoles;

        if (roles === null) {
            return;
        }

        const lines = this.model
            .getSelections()
            .flatMap((selection) => [this.model.positionAt(selection.anchor).line, this.model.positionAt(selection.head).line]);

        for (const range of this.foldRanges) {
            const hidesCaret = lines.some((line) => line > range.startLine && line <= range.endLine);

            if (range.role !== undefined && roles.has(range.role) && !this.settled.has(range.from) && !hidesCaret) {
                this.setCollapsed(range, true);
            }
        }
    }

    /* Folds or opens every range of a role, such as the documentation comments. */
    foldRole(role: FoldRole, collapse: boolean): void {
        for (const range of this.foldRanges) {
            if (range.role === role) {
                this.setCollapsed(range, collapse);
            }
        }

        this.refoldLayout();
    }

    /*
     * Opens every range above a depth and folds the ones at it, which leaves what lies deeper as it was.
     * The outermost ranges are at depth 0, so level 1 shows them open with what they hold folded.
     */
    expandAllToLevel(level: number): void {
        const open: ViewFold[] = [];

        for (const range of this.foldRanges) {
            while (open.length > 0 && !(open.at(-1)!.from <= range.from && range.to <= open.at(-1)!.to)) {
                open.pop();
            }

            if (open.length < level) {
                this.setCollapsed(range, false);
            } else if (open.length === level) {
                this.setCollapsed(range, true);
            }

            open.push(range);
        }

        this.refoldLayout();
    }

    private refoldLayout(): void {
        this.anchorScroll(() => this.layout.configure({ folds: this.foldStates() }));
        this.moveHiddenCarets();
        this.render();
    }

    /* A caret in what a fold hides would be typing where nobody can see; it goes to where the fold's first line stops. */
    private moveHiddenCarets(): void {
        const visible = (offset: number): number => {
            if (!this.layout.hides(offset)) {
                return offset;
            }

            const row = this.layout.rowForLine(this.model.positionAt(offset).line);

            return row.kind === 'text' && row.head !== null ? row.head : this.model.getLine(row.line).end;
        };

        const selections = this.model.getSelections();
        const moved = selections.map((selection) => ({ anchor: visible(selection.anchor), head: visible(selection.head) }));

        if (moved.some((selection, index) => selection.anchor !== selections[index]!.anchor || selection.head !== selections[index]!.head)) {
            this.model.setSelections(moved);
        }
    }

    /* Opens the folds that hide an offset, so a caret or a search result is where it can be seen. */
    ensureVisible(offset: number): void {
        const line = this.model.positionAt(offset).line;
        const row = this.layout.rowForLine(line);

        if (row.kind === 'text') {
            row.replacement?.onReveal?.();
        }

        if (!this.layout.hides(offset)) {
            return;
        }

        for (const range of this.foldRanges) {
            const head = this.headOf(range);

            if ((range.startLine < line && range.endLine >= line) || (range.startLine === line && head !== undefined && offset > head)) {
                this.collapsed.delete(range.from);
                this.settled.add(range.from);
            }
        }

        this.anchorScroll(() => this.layout.configure({ folds: this.foldStates() }));
    }

    /*
     * Where the view goes to have a line at its top. The offset stays within what stands on the line now, since the
     * widget or the wrapped rows it was measured in may not be there yet, or not any more. A line inside a fold has the
     * row of the fold.
     */
    private topOf({ line, offset }: LinePlace): number {
        const { rows } = this.layout;
        const row = this.layout.rowForLine(line);

        if (row.line !== line) {
            return row.top;
        }

        let first = row;
        let last = row;

        while (rows[first.index - 1]?.kind === 'block' && rows[first.index - 1]!.line === line) {
            first = rows[first.index - 1]!;
        }

        while (rows[last.index + 1]?.kind === 'block' && rows[last.index + 1]!.line === line) {
            last = rows[last.index + 1]!;
        }

        // A row of a line's height above it, such as its code vision, is worth its room until it arrives.
        if (offset < Math.min(first.top - row.top, -this.layout.metrics.lineHeight)) {
            return first.top;
        }

        return Math.max(0, row.top + Math.min(offset, last.top + last.height - row.top - 1));
    }

    private placeAt(top: number): LinePlace {
        const { line } = this.layout.rowAt(top);

        return { line, offset: top - this.layout.rowForLine(line).top };
    }

    /* Puts the line the editor was opened on back at the top after anything around it changed height. */
    private holdOpening(): void {
        if (this.opening === null) {
            return;
        }

        if (this.viewport.scrollTop === this.opening.scrollTop) {
            this.settleOpening(this.opening);
        } else {
            this.opening = null;
        }
    }

    private settleOpening(opening: OpeningPlace): void {
        let top = this.topOf(opening.place);

        // A wrapped height is an estimate until measured, and measuring the rows above moves the line.
        for (let attempt = 0; this.wrapWidth !== null && attempt < 3; attempt++) {
            if (!this.layout.syncRows(this.layout.visibleRows(top, this.viewportHeight, this.overscan))) {
                break;
            }

            top = this.topOf(opening.place);
        }

        // Taller content lets it scroll further, and so does a bar of the host that takes some of the viewport.
        const range = this.layout.height - this.viewportHeight;

        if (top !== opening.scrollTop && (top !== opening.asked || range !== opening.range)) {
            this.growContent();
            this.moveTop(top);
            opening.scrollTop = this.viewport.scrollTop;
            this.keptTop = opening.scrollTop;
        }

        opening.asked = top;
        opening.range = range;
    }

    /* The browser scrolls no further than the content is tall. */
    private growContent(): void {
        this.content.style.height = `${this.layout.height}px`;
    }

    /* Keeps the first row on screen where it is while the rows above it change height. */
    private anchorScroll(action: () => void): void {
        if (this.opening !== null && this.viewport.scrollTop === this.opening.scrollTop) {
            action();
            this.holdOpening();

            return;
        }

        const top = this.everScrolled || this.renderedScroll.top > 0 ? this.viewport.scrollTop : 0;

        if (top <= 0) {
            action();

            return;
        }

        const anchor = this.layout.rowAt(top);
        const offset = top - anchor.top;
        const place = this.placeAt(top);
        action();
        const next = this.layout.rowByKey(anchor.key);
        this.growContent();
        // Unwrapping can shrink the anchor below its old offset, and a fold can take it away.
        this.moveTop(next === undefined ? this.topOf(place) : Math.max(0, next.top + Math.min(offset, Math.max(0, next.height - 1))));
    }

    private syncWrap(): void {
        const width =
            this.settings.wrap && this.viewport.clientWidth > 0 ? Math.max(this.layout.metrics.charWidth * 8, this.viewportWidth - RIGHT_PADDING) : null;

        if (width !== this.wrapWidth) {
            this.wrapWidth = width;
            this.layoutVersion++;
            this.anchorScroll(() => this.layout.configure({ wrapWidth: width }));
        }
    }

    private bracketAt({ anchor, head }: EditorSelection): number | undefined {
        if (!this.settings.brackets || Math.abs(head - anchor) > 1) {
            return undefined;
        }

        const candidates = anchor !== head ? [Math.min(anchor, head)] : [head, head - 1];

        return candidates.find((at) => at >= 0 && /[()[\]{}]/.test(this.model.slice(at, at + 1)));
    }

    matchingBracket(selection: { anchor: number; head: number }): { at: number; mate: number | undefined } | null {
        const at = this.bracketAt(selection);

        return at === undefined ? null : { at, mate: this.model.matchBracket(at, this.settings.language)?.mate };
    }

    /* Draws the highlights of the brackets at the carets that the last frame ran out of lexing for. */
    private scheduleBrackets(): void {
        clearTimeout(this.bracketTimer);
        this.bracketTimer = setTimeout(() => this.requestRender(), 0);
    }

    /* A point of the screen in the coordinates of the content, undoing the scale a canvas puts on a node. */
    contentPoint(clientX: number, clientY: number): { x: number; y: number } {
        const rect = this.viewport.getBoundingClientRect?.();

        if (!rect) {
            return { x: clientX - this.gutterWidth + this.viewport.scrollLeft, y: clientY + this.viewport.scrollTop };
        }

        const scale = this.screenScale(rect);

        return {
            x: (clientX - rect.left) / scale.x - this.gutterWidth + this.viewport.scrollLeft,
            y: (clientY - rect.top) / scale.y + this.viewport.scrollTop
        };
    }

    offsetAtPoint(clientX: number, clientY: number): number {
        const point = this.contentPoint(clientX, clientY);
        const hit = this.layout.hitTestRow(point.x, point.y);
        this.rowEndCaret = hit.rowEnd ? hit.offset : null;

        return hit.offset;
    }

    /* The scale a canvas puts on the node the editor is in, which is 1 anywhere else. */
    private screenScale(rect: DOMRect): { x: number; y: number } {
        return {
            x: this.viewport.offsetWidth > 0 ? rect.width / this.viewport.offsetWidth : 1,
            y: this.viewport.offsetHeight > 0 ? rect.height / this.viewport.offsetHeight : 1
        };
    }

    /* The character cell at an offset in the page's pixels, undoing nothing: a popup placed by it is right at any zoom. */
    clientRectOf(offset: number): EditorRect | null {
        const rect = this.viewport.getBoundingClientRect?.();

        if (!rect) {
            return null;
        }

        const scale = this.screenScale(rect);
        const caret = this.layout.caret(offset);
        const left = rect.left + (caret.x + this.gutterWidth - this.viewport.scrollLeft) * scale.x;
        const top = rect.top + (caret.y - this.viewport.scrollTop) * scale.y;

        return { left, top, right: left + this.layout.metrics.charWidth * scale.x, bottom: top + caret.height * scale.y };
    }

    /* The offset of the character under a point of the page, or null over anything that is not text. */
    characterAtPoint(clientX: number, clientY: number, target: EventTarget | null): number | null {
        if (closestElement(target, '.se-inlay, .se-block, .se-line-action, .se-gutter, .se-sticky, .se-fold-chip, .se-overview')) {
            return null;
        }

        const point = this.contentPoint(clientX, clientY);

        if (point.y < 0 || point.y > this.layout.height) {
            return null;
        }

        const row = this.layout.rowAt(point.y);

        if (row.kind !== 'text') {
            return null;
        }

        const hit = this.layout.hitTestRow(point.x, point.y);
        const caret = this.layout.caret(hit.offset);
        const line = this.model.getLine(row.line);
        const offset = point.x >= caret.x ? hit.offset : hit.offset - 1;

        // Past the last character of a line the nearest stop is its end, which no character is under.
        if (offset < line.start || offset >= line.end || Math.abs(point.x - caret.x) > this.layout.metrics.charWidth * 1.5) {
            return null;
        }

        return offset;
    }

    /* The visual line an offset is on, where a caret drawn at the end of a wrapped row counts as being on that row. */
    rowOf(offset: number): { start: number; end: number } {
        const { start, end } = this.layout.visualLine(offset === this.rowEndCaret ? offset - 1 : offset);

        return { start, end };
    }

    /* The lines that stand on one row of the screen: a collapsed fold is a row, from its first line to its last. */
    lineSpan(line: number): { first: number; last: number } {
        const row = this.layout.rowForLine(line);

        return row.kind === 'text' ? { first: row.line, last: row.lastLine } : { first: line, last: line };
    }

    /* The folds that were closed before lines moved stay closed on the lines they went to, which the edit that moved them could not carry. */
    refoldMoved(folded: readonly { startLine: number; endLine: number }[], moves: readonly { from: number; to: number }[]): void {
        const moved = new Map(moves.map((move) => [move.from, move.to]));
        this.refreshFolds();

        for (const range of this.foldRanges) {
            if (moved.size > 0 && [...moved.values()].includes(range.startLine)) {
                this.collapsed.delete(range.from);
            }
        }

        for (const fold of folded) {
            const start = moved.get(fold.startLine);

            const target =
                start === undefined
                    ? undefined
                    : this.foldRanges.find((range) => range.startLine === start && range.endLine === start + fold.endLine - fold.startLine);

            if (target !== undefined) {
                this.setCollapsed(target, true);
            }
        }

        this.refoldLayout();
    }

    /* A caret that went to the end of a wrapped row stays drawn there, though its offset is where the next row starts. */
    markRowEnd(offset: number): void {
        const line = this.model.getLine(this.model.positionAt(offset).line);

        if (offset > line.start && offset < line.end && this.layout.visualLine(offset).start === offset) {
            this.rowEndCaret = offset;
            this.requestRender();
        }
    }

    onHover(listener: (offset: number | null) => void): () => void {
        return subscribe(this.hoverListeners, listener);
    }

    /*
     * The other places the selected text is, found without a language server: only for one selection that
     * holds no line break and is not blank, and not at all when there are more than a few of them.
     */
    private selectionOccurrences(): readonly { from: number; to: number }[] {
        const selections = this.model.getSelections();
        const only = selections.length === 1 ? selections[0]! : null;
        const from = only === null ? 0 : Math.min(only.anchor, only.head);
        const to = only === null ? 0 : Math.max(only.anchor, only.head);
        const key = `${this.revision}|${from}|${to}`;

        if (this.selectionOccurrenceCache.key === key) {
            return this.selectionOccurrenceCache.ranges;
        }

        let ranges: { from: number; to: number }[] = [];
        const text = to - from > 0 && to - from <= OCCURRENCE_TEXT_LIMIT ? this.model.slice(from, to) : '';

        if (text.trim() !== '' && !/[\r\n]/.test(text) && this.model.getLength() <= FOLD_LIMIT) {
            const found = this.model.find(text, { maxResults: OCCURRENCE_LIMIT + 1 });

            ranges =
                found.length > OCCURRENCE_LIMIT
                    ? []
                    : found.filter((match) => match.from !== from || match.to !== to).map((match) => ({ from: match.from, to: match.to }));
        }

        this.selectionOccurrenceCache = { key, ranges };

        return ranges;
    }

    private get paintWindow(): VerticalWindow {
        return { top: this.scrollTop - this.overscan, bottom: this.scrollTop + this.viewportHeight + this.overscan };
    }

    private paintRectangles(from: number, to: number, rows: readonly LayoutRow[]): LayoutRect[] {
        return this.layout.rectangles(from, to, rows, this.paintWindow);
    }

    private visibleTextBounds(row: TextRow): { from: number; to: number } {
        const geometry = this.layout.geometry(row);
        const band = subRowBand(row.top, geometry.subRows, this.layout.metrics.lineHeight, this.paintWindow);

        return {
            from: geometry.start + offsetOfStop(geometry, geometry.rowStarts[band.first]!),
            to:
                band.last + 1 === geometry.subRows
                    ? this.model.getLine(row.line).next
                    : geometry.start + offsetOfStop(geometry, geometry.rowStarts[band.last + 1]!)
        };
    }

    private wrapSigns(rows: readonly LayoutRow[]): WrapSign[] {
        if (!this.layout.wrapping) {
            return [];
        }

        const lineHeight = this.layout.metrics.lineHeight;
        const signs: WrapSign[] = [];

        for (const row of rows) {
            if (row.kind !== 'text' || row.subRows < 2) {
                continue;
            }

            const geometry = this.layout.geometry(row);
            const band = subRowBand(row.top, geometry.subRows, lineHeight, this.paintWindow);

            for (let subRow = band.first; subRow <= band.last; subRow++) {
                const y = row.top + subRow * lineHeight;

                if (subRow + 1 < geometry.subRows) {
                    const x = geometry.rowEnds[subRow]!;
                    signs.push({ x, y, width: this.viewportWidth - x });
                }

                if (subRow > 0) {
                    signs.push({ x: 0, y, width: xOfStop(geometry, geometry.rowStarts[subRow]!) });
                }
            }
        }

        return signs.filter((sign) => sign.width >= 3);
    }

    /* The indentation of a line in columns, or null when it is blank. */
    private indentOf(line: number): number | null {
        const text = this.model.getLine(line).text;
        const lead = /^[\t ]*/.exec(text)![0];

        return lead.length === text.length ? null : indentationColumn(lead, this.settings.tabSize);
    }

    /* The indentation a line is read at: a blank one takes the lesser of the lines around it, so a guide runs through it. */
    private effectiveIndent(line: number): number {
        const own = this.indentOf(line);

        if (own !== null) {
            return own;
        }

        return Math.min(this.nearestIndent(line, -1, GUIDE_SCAN_LINES), this.nearestIndent(line, 1, GUIDE_SCAN_LINES));
    }

    /* The indentation of the first line that is not blank within `reach` lines of `line` in `direction`, or 0. */
    private nearestIndent(line: number, direction: -1 | 1, reach: number): number {
        const last = this.model.getLineCount() - 1;

        for (let at = line + direction, steps = 0; at >= 0 && at <= last && steps < reach; at += direction, steps++) {
            const indent = this.indentOf(at);

            if (indent !== null) {
                return indent;
            }
        }

        return 0;
    }

    /* The scope guide of the caret, worked out again only when the text or the caret's line is not the one it was for. */
    private activeGuide(): { column: number; first: number; last: number } | null {
        const line = this.model.positionAt(this.model.getPrimary().head).line;
        const key = `${this.revision}|${line}|${this.settings.tabSize}`;

        if (this.activeGuideCache?.key !== key) {
            this.activeGuideCache = { key, guide: this.scopeGuide(line) };
        }

        return this.activeGuideCache.guide;
    }

    /* The run of lines around a line that the scope guide there goes along, and the column it is at. */
    private scopeGuide(line: number): { column: number; first: number; last: number } | null {
        const size = this.settings.tabSize;
        const indent = this.effectiveIndent(line);
        const count = this.model.getLineCount();

        const deeper = (at: number, column: number): boolean => at >= 0 && at < count && this.effectiveIndent(at) > column;

        const next = this.nearestIndent(line, 1, GUIDE_SCAN_LINES - 1);
        const previous = this.nearestIndent(line, -1, GUIDE_SCAN_LINES - 1);
        // A line that opens a block, or closes one, is at the edge of its guide: the one that sits at its own indentation.
        const opens = indent % size === 0 && (next > indent || previous > indent) && this.indentOf(line) !== null;
        const column = opens ? indent : indent > 0 ? Math.ceil(indent / size - 1) * size : -1;

        if (column < 0) {
            return null;
        }

        const reaches = (from: number, direction: -1 | 1): number => {
            let at = from;

            while (deeper(at + direction, column) && Math.abs(at - line) < GUIDE_RUN_LINES) {
                at += direction;
            }

            return at;
        };

        const inside = deeper(line, column);
        const first = inside ? reaches(line, -1) : next > indent ? line + 1 : reaches(line - 1, -1);
        const last = inside ? reaches(line, 1) : next > indent ? reaches(line + 1, 1) : line - 1;

        return { column, first, last };
    }

    /* The line and the indentation column of a caret in the whitespace that leads its line, past the first column, where it can stand on a guide. */
    private caretOnGuide(): { line: number; column: number } | null {
        const position = this.model.positionAt(this.model.getPrimary().head);
        const lead = this.model.getLine(position.line).text.slice(0, position.column);

        if (position.column === 0 || !/^[\t ]*$/.test(lead)) {
            return null;
        }

        return { line: position.line, column: indentationColumn(lead, this.settings.tabSize) };
    }

    /*
     * A line at each indentation level of the rows on screen, joined where the lines go on. Apart from them stand the one
     * of the scope around the caret, and as the platform does, the one the caret stands on.
     */
    private guideRects(rows: readonly LayoutRow[]): { plain: LayoutRect[]; active: LayoutRect[] } {
        const size = this.settings.tabSize;
        const charWidth = this.layout.metrics.charWidth;
        const active = this.activeGuide();
        const caret = this.caretOnGuide();
        const plain: LayoutRect[] = [];
        const marked: LayoutRect[] = [];

        interface Open {
            top: number;
            bottom: number;
            first: number;
            last: number;
        }

        const open = new Map<number, Open>();

        const close = (column: number): void => {
            const segment = open.get(column)!;
            open.delete(column);
            const rect = { x: column * charWidth, y: segment.top, width: 1, height: segment.bottom - segment.top };
            const scope = active !== null && active.column === column && segment.last >= active.first && segment.first <= active.last;
            const under = caret !== null && caret.column === column && segment.first <= caret.line && caret.line <= segment.last;
            (scope || under ? marked : plain).push(rect);
        };

        for (const row of rows) {
            if (row.kind !== 'text') {
                for (const segment of open.values()) {
                    segment.bottom = row.top + row.height;
                }

                continue;
            }

            const indent = this.effectiveIndent(row.line);

            for (const column of [...open.keys()]) {
                if (column >= indent) {
                    close(column);
                }
            }

            for (let column = 0; column < indent; column += size) {
                const segment = open.get(column);

                if (segment === undefined) {
                    open.set(column, { top: row.top, bottom: row.top + row.height, first: row.line, last: row.lastLine });
                } else {
                    segment.bottom = row.top + row.height;
                    segment.last = row.lastLine;
                }
            }
        }

        for (const column of [...open.keys()]) {
            close(column);
        }

        return { plain, active: marked };
    }

    selectionAtPoint(clientX: number, clientY: number): EditorSelection | null {
        const point = this.contentPoint(clientX, clientY);
        const rows = this.layout.visibleRows(this.viewport.scrollTop, this.viewportHeight, 0);

        return (
            this.model.getSelections().find((selection) => {
                const from = Math.min(selection.anchor, selection.head);
                const to = Math.max(selection.anchor, selection.head);

                return (
                    from !== to &&
                    this.layout
                        .rectangles(from, to, rows)
                        .some((rect) => point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height)
                );
            }) ?? null
        );
    }

    setColumnMode(on: boolean): void {
        this.columnMode = on;
        this.root.dataset.column = String(on);
    }

    setDropCaret(offset: number | null): void {
        this.dropCaret = offset;
        this.render();
    }

    /* The pointer moved over the editor; a drag in progress is not a hover. */
    hoverMoved(event: PointerEvent): void {
        this.content.classList.toggle(
            'se-over-selection',
            !this.settings.readOnly && event.buttons === 0 && this.selectionAtPoint(event.clientX, event.clientY) !== null
        );

        this.setHover(event.buttons === 0 ? this.characterAtPoint(event.clientX, event.clientY, event.target) : null);
        this.setInlayHover(event.buttons === 0 ? event.target : null);
    }

    /* The hint, and the part of its label, an event happened on, or null anywhere else. */
    inlayAt(target: EventTarget | null): { id: string; part: number | null; element: HTMLElement } | null {
        const element = closestElement(target, '.se-inlay');

        if (!element?.dataset.inlayId) {
            return null;
        }

        const part = (target as HTMLElement).closest<HTMLElement>('[data-part]');

        return { id: element.dataset.inlayId, part: part === null ? null : Number(part.dataset.part), element: part ?? element };
    }

    setInlayHover(target: EventTarget | null): void {
        const found = this.inlayAt(target);

        if (found?.id === this.inlayHover?.id && found?.part === this.inlayHover?.part) {
            return;
        }

        this.inlayHover = found === null ? null : { id: found.id, part: found.part };
        emit(this.inlayHoverListeners, found === null ? null : { id: found.id, part: found.part, rect: found.element.getBoundingClientRect() });
    }

    onInlayHover(listener: (target: EditorInlayTarget | null) => void): () => void {
        return subscribe(this.inlayHoverListeners, listener);
    }

    /* Draws a hint or one of its parts as a link, which only the pill on screen can show. The target outlives a repaint of its line. */
    setInlayLink(target: { id: string; part: number | null } | null): void {
        this.inlayLink = target === null ? null : { id: target.id, part: target.part };
        this.applyInlayLink();
    }

    private applyInlayLink(): void {
        const target = this.inlayLink;

        if (target === null && this.inlayLinkElement === null) {
            return;
        }

        let element: HTMLElement | undefined;

        if (target !== null) {
            const pill = Array.from(this.content.querySelectorAll<HTMLElement>('[data-inlay-id]')).find((candidate) => candidate.dataset.inlayId === target.id);

            element =
                target.part === null
                    ? pill
                    : (Array.from(pill?.querySelectorAll<HTMLElement>('[data-part]') ?? []).find((part) => part.dataset.part === String(target.part)) ?? pill);
        }

        if (element === this.inlayLinkElement) {
            return;
        }

        this.inlayLinkElement?.classList.remove('se-inlay-link');
        element?.classList.add('se-inlay-link');
        this.inlayLinkElement = element ?? null;
    }

    setHover(offset: number | null): void {
        if (offset === this.hoverOffset) {
            return;
        }

        this.hoverOffset = offset;
        emit(this.hoverListeners, offset);
    }

    getLineHeight(line: number): number {
        if (!Number.isInteger(line) || line < 0 || line >= this.model.getLineCount() || this.layout.isHidden(line)) {
            return 0;
        }

        return this.layout.rowForLine(line).height;
    }

    onLineHeights(listener: () => void): () => void {
        return subscribe(this.lineHeightListeners, listener);
    }

    setScrollTop(top: number): void {
        if (!Number.isFinite(top)) {
            return;
        }

        this.cancelScroll();
        const next = Math.max(0, top);

        if (this.viewport.scrollTop === next) {
            return;
        }

        this.moveTop(next);
        this.render();
    }

    onViewChange(listener: () => void): () => void {
        return subscribe(this.viewListeners, listener);
    }

    private announceView(): void {
        const key = `${this.scrollTop}|${this.scrollLeft}|${this.clientWidth}|${this.clientHeight}|${this.layout.height}`;

        if (key === this.viewKey) {
            return;
        }

        this.viewKey = key;
        emit(this.viewListeners);
    }

    private caretOf(head: number): LayoutRect {
        return this.layout.caret(head, head === this.ghost?.at ? 'before' : 'after', head === this.rowEndCaret);
    }

    /* Where the view is, or where a scroll on its way will leave it, which is what the next scroll goes by. */
    get scrollPlace(): { x: number; y: number } {
        return this.scrollRun?.to ?? { x: this.viewport.scrollLeft, y: this.viewport.scrollTop };
    }

    /* Where the view is without asking the page, which on closing would lay out everything that just changed around it. */
    get keptScrollTop(): number {
        return this.scrollRun?.to.y ?? this.keptTop;
    }

    /* The line at the top of the view, read off the layout like `keptScrollTop`; null at the top of the file. */
    get keptTopLine(): LinePlace | null {
        if (this.opening !== null && this.scrollRun === null && this.keptTop === this.opening.scrollTop) {
            return this.opening.place;
        }

        const top = this.keptScrollTop;

        return top <= 0 ? null : this.placeAt(top);
    }

    private moveTop(top: number): void {
        this.keptTop = top;
        this.viewport.scrollTop = top;
    }

    /* Folds, carets and scroll position on mounting, drawn once after all of them. */
    place(action: () => void): void {
        this.placing = true;

        try {
            action();
        } finally {
            this.placing = false;
        }

        this.invalidate();
    }

    /* Opens at a scroll position, before anything was drawn there. */
    openAt(top: number): void {
        this.syncGutter();
        this.syncWrap();

        if (this.wrapWidth !== null) {
            // The rows at the top get the heights they had when the position was kept, and a wrapped height is an estimate until measured.
            this.layout.syncRows(this.layout.visibleRows(0, this.viewportHeight, this.overscan));
        }

        this.growContent();
        this.moveTop(top);
    }

    /* Opens on a line, and stays on it until a scroll or an edit while what stands above it arrives. */
    openAtLine(line: number, offset: number): void {
        this.syncGutter();
        this.syncWrap();
        this.opening = { place: { line, offset }, asked: 0, scrollTop: 0, range: 0 };
        this.settleOpening(this.opening);
    }

    cancelScroll(): void {
        if (this.scrollRun !== null) {
            this.document.defaultView?.cancelAnimationFrame?.(this.scrollRun.frame);
            this.scrollRun = null;
        }
    }

    private reducedMotion(): boolean {
        return this.document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    }

    /*
     * Takes the view to a place: at once when it is no more than a line away, there is no frame to move it
     * in or motion is reduced, and over a moment otherwise. Another scroll, the wheel or a touch ends it.
     */
    scrollTo(x: number, y: number, animate = true): void {
        this.cancelScroll();
        const view = this.document.defaultView;
        const distance = Math.hypot(x - this.viewport.scrollLeft, y - this.viewport.scrollTop);
        const duration = scrollDuration(distance, this.layout.metrics.lineHeight);

        if (!animate || duration === 0 || view?.requestAnimationFrame === undefined || this.reducedMotion()) {
            this.moveTop(y);
            this.viewport.scrollLeft = x;

            return;
        }

        const run = { frame: 0, from: { x: this.viewport.scrollLeft, y: this.viewport.scrollTop }, to: { x, y }, start: null as number | null, duration };

        const step = (time: number): void => {
            if (this.scrollRun !== run || this.disposed) {
                return;
            }

            run.start ??= time;
            const fraction = Math.min(1, (time - run.start) / run.duration);
            const eased = easeOut(fraction);
            this.moveTop(Math.round(run.from.y + (run.to.y - run.from.y) * eased));
            this.viewport.scrollLeft = Math.round(run.from.x + (run.to.x - run.from.x) * eased);

            if (fraction >= 1) {
                this.scrollRun = null;

                return;
            }

            run.frame = view.requestAnimationFrame(step);
        };

        this.scrollRun = run;
        run.frame = view.requestAnimationFrame(step);
    }

    /* Scrolls an offset into view the way `kind` asks; the pinned headers at the top count as not being view. */
    revealOffset(offset: number, kind: ScrollKind = 'relative', animate = true): void {
        this.ensureVisible(offset);
        this.syncWrap();
        const caret = this.layout.caret(offset);
        const row = this.layout.rowForLine(this.model.positionAt(offset).line);
        const above = this.layout.rows[Math.max(0, row.index - 1)]!;
        const width = this.viewportWidth;
        this.content.style.height = `${this.layout.height}px`;
        this.content.style.width = `${Math.max(this.layout.width, width)}px`;
        // The headers pinned at the top change with the scroll, so the position is worked out again where it lands.
        const place = this.scrollPlace;
        let cover = this.stickyHeightAt(place.y);
        let position = place;

        for (let attempt = 0; attempt < 3; attempt++) {
            position = scrollPosition(
                {
                    target: { x: caret.x, y: caret.y },
                    view: { x: place.x, y: place.y + cover, width, height: this.viewportHeight - cover },
                    content: { width: Math.max(this.layout.width, width), height: this.layout.height },
                    lineHeight: this.layout.metrics.lineHeight,
                    charWidth: this.layout.metrics.charWidth,
                    topBound: above.top,
                    bottomBound: row.top + row.height + this.layout.metrics.lineHeight,
                    horizontal: !this.settings.wrap,
                    inset: cover
                },
                kind
            );

            const next = this.stickyHeightAt(position.y);

            if (next === cover) {
                break;
            }

            cover = next;
        }

        this.scrollTo(position.x, position.y, animate);
        this.requestRender();
    }

    revealCaret(kind: ScrollKind = 'relative'): void {
        this.revealOffset(this.model.getPrimary().head, kind);
    }

    setReplacePreview(replacement: string | null, preserveCase = false): void {
        this.replacePreview = replacement === null ? null : { text: replacement, preserveCase };
        this.find.setPreview(replacement !== null);
        this.paintPreview();
    }

    /* Shown only when it says something the replacement text does not, as a regular expression's does. */
    private paintPreview(): void {
        const match = this.find.currentMatch;
        const wanted = this.replacePreview;
        let shown: string | null = null;

        if (wanted !== null && match?.regex === true && wanted.text.length <= 10000) {
            try {
                const text = replacementText(this.model.getText(), match, wanted.text, false, wanted.preserveCase, 10000);
                shown = text === wanted.text ? null : text;
            } catch {
                // An output over the limit shows no preview.
            }
        }

        this.preview.hidden = shown === null;

        if (shown === null || match === null) {
            return;
        }

        const start = this.layout.caret(match.from);
        const end = this.layout.caret(match.to);
        this.preview.textContent = shown;
        this.preview.style.left = `${(start.x + end.x) / 2}px`;
        this.preview.style.top = `${end.y + end.height}px`;
    }

    setFind(query: EditorFindQuery | null, reveal: boolean): void {
        this.find.set(query);
        this.announceFind();

        if (reveal) {
            this.revealFind();
        }

        this.render();
    }

    stepFind(direction: 1 | -1): void {
        this.find.step(direction);
        this.announceFind();
        this.revealFind();
        this.render();
    }

    onFind(listener: (state: EditorFindState) => void): () => void {
        return subscribe(this.findListeners, listener);
    }

    private announceFind(): void {
        emit(this.findListeners, this.find.state);
    }

    revealFind(): void {
        const mark = this.find.currentMark;

        if (mark) {
            this.revealOffset(mark.from, 'center');
        }
    }

    /* Colors the lines on and just past the screen, a slice at a time so typing never waits on a grammar. */
    colorAhead(immediate = false): void {
        if (this.disposed || this.lineTokenProvider !== null || !this.tokens.ready) {
            return;
        }

        clearTimeout(this.colorTimer);
        const target = this.layout.rowAt(this.scrollTop + this.viewportHeight).line + COLOR_MARGIN;

        if (this.tokens.covers(target)) {
            return;
        }

        this.colorTimer = setTimeout(
            () => {
                const changed = this.tokens.advance(target, COLOR_SLICE_MS);

                if (changed) {
                    this.render();
                }

                this.colorAhead();
            },
            immediate ? 0 : 1
        );
    }

    /* Source numbering can be much larger than the display document's line count. */
    private syncGutter(): void {
        if (this.lineNumberProvider !== null && this.lineNumberRevision !== this.model.getRevision()) {
            const provider = this.lineNumberProvider;
            this.lineNumberLabels = Array.from({ length: this.model.getLineCount() }, (_, line) => provider(line));
            this.lineNumberWidth = this.lineNumberLabels.reduce((width, label) => Math.max(width, label?.length ?? 0), 0);
            this.lineNumberRevision = this.model.getRevision();
            this.stickyEntries = [];
        }

        const digits = this.lineNumberProvider === null ? String(this.model.getLineCount()).length : this.lineNumberWidth;
        const width = Math.max(MIN_GUTTER_WIDTH, Math.ceil(digits * this.layout.metrics.charWidth) + 40);

        if (width !== this.gutterWidth) {
            this.gutterWidth = width;
            this.root.style.setProperty('--se-gutter-width', `${width}px`);
        }
    }

    /* A render in the next frame, so a key that moves the caret and scrolls, and the scroll event after it, paint once together. */
    requestRender(): void {
        if (this.disposed || this.frame !== undefined) {
            return;
        }

        const view = this.document.defaultView;

        if (!view?.requestAnimationFrame) {
            this.render();

            return;
        }

        this.frame = view.requestAnimationFrame(() => {
            this.frame = undefined;
            this.render();
        });
    }

    /*
     * What a host hands over in one go (settings, tokens, lenses, marks) draws once, right after the code that
     * hands it over and before the frame shows it. Ten renders in a row each forced a layout of the whole page,
     * which a canvas full of editors paid for every one of them. A page without frames draws at once.
     */
    private invalidate(): void {
        if (this.disposed || this.renderOwed) {
            return;
        }

        if (!this.document.defaultView?.requestAnimationFrame) {
            this.render();

            return;
        }

        this.renderOwed = true;
        queueMicrotask(() => {
            if (this.renderOwed) {
                this.render();
            }
        });
    }

    /*
     * The viewport scrolled, by the wheel, a scroll bar or the browser. A scroll event comes before the
     * frame's paint, so drawing here puts the rows, the pinned headers and the overlays in the frame the
     * scroll shows in; a render already queued for this frame follows right after.
     */
    scrolled(): void {
        this.everScrolled = true;
        this.keptTop = this.viewport.scrollTop;

        if (this.opening !== null && this.keptTop !== this.opening.scrollTop) {
            this.opening = null;
        }

        if (this.frame === undefined && (this.keptTop !== this.renderedScroll.top || this.viewport.scrollLeft !== this.renderedScroll.left)) {
            this.render();
        }
    }

    render(): void {
        if (this.disposed || this.rendering || this.placing) {
            return;
        }

        // Drawn now, so a frame still asked for would only draw the same again.
        this.renderOwed = false;

        if (this.frame !== undefined) {
            this.document.defaultView?.cancelAnimationFrame?.(this.frame);
            this.frame = undefined;
        }

        this.rendering = true;

        try {
            this.syncGutter();
            this.syncWrap();
            this.holdOpening();

            this.frameGeometry = {
                top: this.viewport.scrollTop,
                left: this.viewport.scrollLeft,
                width: this.viewport.clientWidth,
                height: this.viewport.clientHeight
            };

            let rows = this.layout.visibleRows(this.scrollTop, this.viewportHeight, this.overscan);

            if (this.layout.syncRows(rows)) {
                rows = this.layout.visibleRows(this.scrollTop, this.viewportHeight, this.overscan);
            }

            const lastLine = rows.at(-1)?.line ?? 0;
            const firstRow = this.layout.rowAt(this.scrollTop);
            this.topAnchor = { offset: this.model.getLine(firstRow.line).start, delta: this.scrollTop - this.layout.rowForLine(firstRow.line).top };

            if (this.lineTokenProvider === null && lastLine - this.tokens.colored <= COLOR_MARGIN * 4) {
                this.tokens.advance(lastLine, FIRST_PAINT_MS);
            }

            const paint = {
                layoutVersion: this.layoutVersion,
                whitespace: this.settings.whitespace,
                tokensOf: (line: number) => this.styledTokensOf(line),
                viewportWidth: this.viewportWidth - RIGHT_PADDING,
                window: this.paintWindow,
                hostLeft: this.scrollLeft - this.gutterWidth,
                hostWidth: this.viewportWidth + this.gutterWidth,
                onUnfold: (line: number) => this.toggleFold(line, false)
            };

            if (this.painter.paint(rows, paint)) {
                rows = this.layout.visibleRows(this.scrollTop, this.viewportHeight, this.overscan);
                this.painter.paint(rows, paint);
            }

            this.applyInlayLink();
            this.content.style.height = `${this.layout.height}px`;
            this.content.style.width = `${Math.max(this.layout.width, this.viewportWidth)}px`;
            this.renderedScroll = { top: this.scrollTop, left: this.scrollLeft };
            this.keptTop = this.scrollTop;
            this.paintDecorations(rows);
            this.paintPreview();
            this.paintSticky();
            this.paintOverview();
            this.paintRemote();
            this.paintLineActions();

            if (this.attributionPointer !== null) {
                this.refreshAttributionHover();
            }

            if (this.changePointer !== null) {
                this.refreshChangeHover();
            }

            this.announceScope();
            this.announceView();
            this.colorAhead();
        } finally {
            this.frameGeometry = null;
            this.rendering = false;
        }

        if (!this.disposed && this.announcedLineHeights !== this.layout.lineHeightsVersion) {
            this.announcedLineHeights = this.layout.lineHeightsVersion;
            // Hosts may adjust rows in response; rendering must already have finished.
            emit(this.lineHeightListeners);
        }
    }

    private paintDecorations(rows: readonly LayoutRow[]): void {
        const selections = this.model.getSelections();
        const primary = this.model.getPrimary();
        const focused = this.focused;
        const foldable = new Map<number, boolean>();

        for (const range of this.foldRanges) {
            foldable.set(range.startLine, (foldable.get(range.startLine) ?? false) || this.collapsed.has(range.from));
        }

        const lastRow = rows.at(-1);
        const firstLine = rows[0]?.line ?? 0;
        const lastLine = lastRow?.kind === 'text' ? lastRow.lastLine : (lastRow?.line ?? 0);
        const highlighted = this.runLines(this.highlights, firstLine, lastLine);
        const shownFrom = this.model.offsetAt({ line: firstLine, column: 0 });
        const shownTo = lastLine + 1 < this.model.getLineCount() ? this.model.offsetAt({ line: lastLine + 1, column: 0 }) : this.model.getLength();

        paintGutter(this.gutterLines, this.layout, rows, {
            lineNumber: (line) => this.lineNumberLabel(line),
            changes: this.changedLines(firstLine, lastLine),
            attribution: this.runLines(this.attribution, firstLine, lastLine),
            highlights: highlighted,
            activeLines: new Set(
                selections
                    .filter((selection) => selection.head >= shownFrom && selection.head <= shownTo)
                    .map((selection) => this.model.positionAt(selection.head).line)
            ),
            foldable,
            lineLabel: (line) => this.lineLabelProvider?.(line) ?? null,
            foldName: (line, collapsed) => this.foldName(line, collapsed),
            action: this.gutterAction,
            markers: this.markersByLine()
        });

        const marks: { className: string; rects: LayoutRect[]; background?: string }[] = this.highlightMarks(rows, highlighted);
        const row = this.layout.rowForLine(this.model.positionAt(primary.head).line);

        const currentLine =
            primary.anchor === primary.head && row.kind === 'text'
                ? { x: 0, y: row.top, width: Math.max(this.layout.width, this.viewportWidth), height: row.height }
                : null;

        for (const kind of ['text', 'read', 'write'] as const) {
            const group = this.occurrences.filter((mark) => (mark.kind ?? 'text') === kind && mark.to >= shownFrom && mark.from <= shownTo);

            if (group.length > 0) {
                marks.push({
                    className: kind === 'write' ? 'se-occurrence se-occurrence-write' : 'se-occurrence',
                    rects: group.flatMap((mark) => this.paintRectangles(mark.from, mark.to, rows))
                });
            }
        }

        if (this.hippieSource !== null) {
            marks.push({ className: 'se-hippie-source', rects: this.paintRectangles(this.hippieSource.from, this.hippieSource.to, rows) });
        }

        const marginX = this.settings.rightMargin === null ? null : this.settings.rightMargin * this.layout.metrics.charWidth;

        // A margin past the content would stretch the scroll extent to itself, so it shows only where the text or the view reaches it.
        if (marginX !== null && marginX < Math.max(this.layout.width, this.viewportWidth)) {
            marks.push({ className: 'se-margin', rects: [{ x: marginX, y: 0, width: 1, height: this.layout.height }] });
        }

        if (this.settings.guides) {
            const guides = this.guideRects(rows);
            marks.push({ className: 'se-guide', rects: guides.plain }, { className: 'se-guide se-guide-active', rects: guides.active });
        }

        paintSigns(this.signs, this.wrapSigns(rows), this.layout.metrics.lineHeight);
        const alike = this.selectionOccurrences();

        if (alike.length > 0) {
            marks.push({ className: 'se-occurrence', rects: alike.flatMap((range) => this.paintRectangles(range.from, range.to, rows)) });
        }

        const faded: LayoutRect[] = [];
        const struck: LayoutRect[] = [];

        for (const marker of this.markers) {
            // A file can hold thousands of markers, and every frame of a scroll paints only the rows in sight.
            if (marker.to <= marker.from || marker.to < shownFrom || marker.from > shownTo) {
                continue;
            }

            const rects = this.paintRectangles(marker.from, marker.to, rows);

            if (marker.severity !== 'hint') {
                marks.push({ className: `se-squiggle se-squiggle-${marker.severity}`, rects });
            }

            if (marker.unnecessary) {
                faded.push(...rects);
            }

            if (marker.deprecated) {
                struck.push(...rects);
            }
        }

        const current = this.find.currentMark;
        const textRows = rows.filter((candidate) => candidate.kind === 'text');
        const visibleFrom = textRows.length > 0 ? this.visibleTextBounds(textRows[0]!).from : 0;
        const visibleTo = textRows.length > 0 ? this.visibleTextBounds(textRows.at(-1)!).to : 0;
        const found = this.find.matchesBetween(visibleFrom, visibleTo);

        const spans =
            current !== null &&
            !found.some((mark) => mark.from === current.from && mark.to === current.to) &&
            current.to >= visibleFrom &&
            current.from <= visibleTo
                ? [...found, current]
                : found;

        for (const mark of spans) {
            if (mark.to > mark.from) {
                marks.push({
                    className: mark.from === current?.from && mark.to === current.to ? 'se-find-current' : 'se-find-match',
                    rects: this.paintRectangles(mark.from, mark.to, rows)
                });
            }
        }

        const seen = new Set<number>();

        for (const [index, selection] of selections.entries()) {
            // A caret off screen has no bracket to draw, except the primary one, whose mate may be on screen.
            if (index < selections.length - 1 && (selection.head < visibleFrom - 1 || selection.head > visibleTo + 1)) {
                continue;
            }

            const at = this.bracketAt(selection);

            if (at === undefined) {
                continue;
            }

            const match = this.model.matchBracket(at, this.settings.language, BRACKET_FRAME_LIMIT);

            if (match === null) {
                this.scheduleBrackets();

                break;
            }

            if (match === undefined) {
                continue;
            }

            if (match.mate === undefined) {
                marks.push({ className: 'se-bracket-unmatched', rects: this.paintRectangles(at, at + 1, rows) });

                continue;
            }

            for (const offset of [at, match.mate]) {
                if (!seen.has(offset)) {
                    seen.add(offset);
                    marks.push({ className: 'se-bracket-match', rects: this.paintRectangles(offset, offset + 1, rows) });
                }
            }
        }

        const selected = selections.flatMap(({ anchor, head }) =>
            anchor === head ? [] : this.paintRectangles(Math.min(anchor, head), Math.max(anchor, head), rows)
        );

        paintOverlays(this.overlays, { currentLine, selections: selected, focused, marks });

        paintOver(this.over, [
            { className: 'se-faded', rects: faded },
            { className: 'se-struck', rects: struck },
            { className: 'se-link', rects: this.link === null ? [] : this.paintRectangles(this.link.from, this.link.to, rows) }
        ]);

        const top = this.scrollTop;

        // Only where typing would land: a read-only text, or a window that is not in front, takes no caret.
        const caretRects =
            focused && !this.settings.readOnly && this.document.hasFocus?.() !== false
                ? selections
                      .map((selection) => ({ ...this.caretOf(selection.head), primary: selection === selections.at(-1) }))
                      .filter((rect) => rect.y + rect.height >= top - rect.height && rect.y <= top + this.viewportHeight)
                : [];

        const caretKey = caretRects.map((rect) => `${rect.x},${rect.y}`).join(' ');

        if (caretKey !== this.caretKey) {
            this.caretKey = caretKey;
            this.carets.dataset.moving = 'true';
            clearTimeout(this.caretTimer);
            this.caretTimer = setTimeout(() => delete this.carets.dataset.moving, CARET_SOLID_MS);
        }

        paintCarets(this.carets, [...caretRects, ...(this.dropCaret === null ? [] : [{ ...this.layout.caret(this.dropCaret), primary: false, drop: true }])]);
        const caret = this.caretOf(primary.head);
        this.input.style.left = `${this.gutterWidth + Math.max(0, Math.min(this.viewportWidth - 2, caret.x - this.scrollLeft))}px`;
        this.input.style.top = `${Math.max(0, Math.min(this.viewportHeight - this.layout.metrics.lineHeight, caret.y - top))}px`;
        this.input.style.height = `${this.layout.metrics.lineHeight}px`;
        this.root.dataset.carets = String(selections.length);
    }

    /*
     * The lines the host marked in a layer, which stay on their lines through edits until the layer is set again. Layers
     * draw together; where two mark the same line the layer that was set first after being empty sits below the later one.
     */
    setChangeMarks(marks: readonly EditorChangeMark[], layer = ''): void {
        const last = this.model.getLineCount();

        const clamp = (line: number): number => Math.min(last, Math.max(1, Math.trunc(line) || 1)) - 1;

        if (marks.length === 0) {
            this.changeLayers.delete(layer);
        } else {
            this.changeLayers.set(
                layer,
                marks.map((mark) => {
                    const from = this.model.getLine(clamp(mark.startLine)).start;

                    return {
                        kind: mark.kind,
                        from,
                        to: mark.kind === 'deleted' ? from : this.model.getLine(Math.max(clamp(mark.startLine), clamp(mark.endLine))).end
                    };
                })
            );
        }

        this.changeVersion++;
        this.invalidate();
    }

    /*
     * How every marked line differs. The layer that last became non-empty wins a shared line for every kind; inside one
     * layer a removal never covers a line that was added or changed, as its mark sits on the line after the removed text.
     */
    private resolvedChanges(): {
        lines: Map<number, EditorChangeKind>;
        owners: Map<number, { kind: EditorChangeKind; layer: string; index: number }>;
        runs: { kind: EditorChangeKind; start: number; end: number }[];
    } {
        if (this.changeCache?.version === this.changeVersion) {
            return this.changeCache;
        }

        const lines = new Map<number, EditorChangeKind>();
        const owners = new Map<number, { kind: EditorChangeKind; layer: string; index: number }>();

        for (const [name, marks] of this.changeLayers) {
            const layer = new Map<number, { kind: EditorChangeKind; layer: string; index: number }>();

            for (const [index, mark] of marks.entries()) {
                const start = this.model.positionAt(mark.from).line;
                const end = mark.kind === 'deleted' ? start : this.model.positionAt(Math.max(mark.from, mark.to)).line;

                for (let line = start; line <= end; line++) {
                    if (mark.kind !== 'deleted' || !layer.has(line)) {
                        layer.set(line, { kind: mark.kind, layer: name, index });
                    }
                }
            }

            for (const [line, owner] of layer) {
                lines.set(line, owner.kind);
                owners.set(line, owner);
            }
        }

        const runs: { kind: EditorChangeKind; start: number; end: number }[] = [];

        for (const line of [...lines.keys()].sort((left, right) => left - right)) {
            const kind = lines.get(line)!;
            const run = runs.at(-1);

            if (run !== undefined && kind !== 'deleted' && run.kind === kind && run.end === line - 1) {
                run.end = line;
            } else {
                runs.push({ kind, start: line, end: line });
            }
        }

        this.changeCache = { version: this.changeVersion, lines, owners, runs };

        return this.changeCache;
    }

    private changedLines(first: number, last: number): Map<number, EditorChangeKind> {
        const { lines } = this.resolvedChanges();
        const visible = new Map<number, EditorChangeKind>();

        for (let line = first; line <= last; line++) {
            const kind = lines.get(line);

            if (kind !== undefined) {
                visible.set(line, kind);
            }
        }

        return visible;
    }

    /* The carets of agents, each at an offset that follows its text through edits until the host sets them again. */
    setRemoteCarets(carets: readonly { id: string; name: string; color: string; at: number }[]): void {
        this.remoteCarets = carets.map((caret) => ({ ...caret }));
        this.remoteKey = null;
        this.render();
    }

    private paintRemote(): void {
        const lineHeight = this.layout.metrics.lineHeight;
        const top = this.scrollTop;
        const cover = this.stickyHeightAt(top);
        const carets: RemoteCaret[] = [];

        for (const remote of this.remoteCarets) {
            const line = this.model.positionAt(remote.at).line;
            const row = this.layout.rowForLine(line);

            if (row.kind !== 'text' || row.line !== line) {
                continue;
            }

            const place = this.layout.caret(remote.at);
            const x = Math.round(place.x);
            const y = Math.round(place.y);

            if (y + lineHeight < top - REMOTE_LABEL_HEIGHT || y > top + this.viewportHeight) {
                continue;
            }

            carets.push({ id: remote.id, name: remote.name, color: remote.color, x, y, height: lineHeight, below: y - top - cover < REMOTE_LABEL_HEIGHT });
        }

        const key = carets.map((caret) => `${caret.id}|${caret.name}|${caret.color}|${caret.x},${caret.y},${caret.below}`).join('\n');

        if (key !== this.remoteKey) {
            this.remoteKey = key;
            paintRemoteCarets(this.remote, carets);
        }
    }

    /* The host's own DOM after the end of a line, which stays on its line through edits until the owner sets its actions again. */
    setLineActions(owner: string, actions: readonly { id: string; at: number; render: HostMount }[]): void {
        if (actions.length === 0) {
            if (!this.lineActions.has(owner)) {
                return;
            }

            this.lineActions.delete(owner);
        } else {
            this.lineActions.set(owner, [...actions]);
        }

        const wanted = new Set([...this.lineActions].flatMap(([name, entries]) => entries.map((entry) => `${name}\0${entry.id}`)));

        for (const key of [...this.actionElements.keys()]) {
            if (!wanted.has(key)) {
                this.removeActionElement(key);
            }
        }

        this.invalidate();
    }

    /* Out of the map first, so a disposer that sets actions again finds the element gone. */
    private removeActionElement(key: string): void {
        const mounted = this.actionElements.get(key);

        if (mounted === undefined) {
            return;
        }

        this.actionElements.delete(key);
        mounted.element.remove();
        mounted.dispose?.();
    }

    private paintLineActions(): void {
        for (const owner of this.lineActions.keys()) {
            // An owner that set its actions anew from inside a render is painted once more, with the new ones; a draw never nests.
            if (!this.paintOwnerActions(owner)) {
                this.paintOwnerActions(owner);
            }
        }
    }

    /* False when the owner set its actions anew from inside a render, which leaves the rest of the list it was painting stale. */
    private paintOwnerActions(owner: string): boolean {
        const lineHeight = this.layout.metrics.lineHeight;
        const top = this.scrollTop;
        const entries = this.lineActions.get(owner) ?? [];

        for (const entry of entries) {
            const key = `${owner}\0${entry.id}`;
            let element = this.actionElements.get(key)?.element;

            if (element === undefined) {
                element = this.document.createElement('div');
                element.className = 'se-line-action';
                element.addEventListener('pointerdown', (event) => event.stopPropagation());
                element.addEventListener('mousedown', (event) => event.stopPropagation());
                this.actions.append(element);
                const mounted: { element: HTMLElement; dispose: (() => void) | void } = { element, dispose: undefined };
                this.actionElements.set(key, mounted);
                const dispose = entry.render(element);

                // An owner that took the element away again from inside its own render gets it disposed at once.
                if (this.actionElements.get(key) !== mounted) {
                    dispose?.();

                    if (this.lineActions.get(owner) !== entries) {
                        return false;
                    }

                    continue;
                }

                mounted.dispose = dispose;

                if (this.lineActions.get(owner) !== entries) {
                    return false;
                }
            }

            const line = this.model.positionAt(entry.at).line;
            const row = this.layout.rowForLine(line);
            const place = row.kind === 'text' && row.line === line ? this.layout.caret(this.model.getLine(line).end) : null;

            if (place === null || place.y + lineHeight < top - this.viewportHeight || place.y > top + 2 * this.viewportHeight) {
                element.hidden = true;

                continue;
            }

            element.hidden = false;
            const left = Math.round(place.x) + LINE_ACTION_GAP;
            const room = this.scrollLeft + this.viewportWidth - LINE_ACTION_GAP - left;
            element.style.left = `${left}px`;
            element.style.top = `${Math.round(place.y)}px`;
            element.style.height = `${lineHeight}px`;
            // On a line as wide as the viewport the action moves back over the text; the percentage is its own width, so nothing is measured.
            element.style.transform = `translateX(min(0px, calc(${Math.round(room)}px - 100%)))`;
        }

        return true;
    }

    /* Bars in the gutter for runs of lines, which follow their text through edits until the host sets them again. */
    setAttributionMarks(marks: readonly { id: string; startLine: number; endLine: number; color: string }[]): void {
        this.attribution.set(marks, this.model.getLineCount(), (line) => this.model.getLine(line));
        this.invalidate();
    }

    /* Lines the host tinted, which follow their text through edits until it sets them again. */
    setLineHighlights(highlights: readonly EditorLineHighlight[]): void {
        this.highlights.set(
            highlights.map((highlight) => ({ id: '', ...highlight })),
            this.model.getLineCount(),
            (line) => this.model.getLine(line)
        );

        this.invalidate();
    }

    private runLines(runs: AttributionRuns, first: number, last: number): Map<number, AttributedLines> {
        return runs.linesIn(first, last, this.model.getLine(first).start, this.model.getLine(last).end, (offset) => this.model.positionAt(offset).line);
    }

    /* One box per row, so a row of the host's between two tinted lines stays clear. */
    private highlightMarks(
        rows: readonly LayoutRow[],
        lines: ReadonlyMap<number, AttributedLines>
    ): { className: string; rects: LayoutRect[]; background: string }[] {
        const byBackground = new Map<string, LayoutRect[]>();
        const width = Math.max(this.layout.width, this.viewportWidth);
        const emphasisByColor = new Map<string, LayoutRect[]>();

        for (const row of rows) {
            const highlight = row.kind === 'text' ? lines.get(row.line) : undefined;

            if (highlight !== undefined) {
                const background = highlight.fill === undefined ? tintValue(highlight.color) : colorValue(highlight.fill);
                const rects = byBackground.get(background) ?? [];
                rects.push({ x: 0, y: row.top, width, height: row.height });
                byBackground.set(background, rects);

                if (row.kind === 'text' && highlight.emphasis !== undefined) {
                    const bounds = this.model.getLine(row.line);
                    const emphasisBackground = `color-mix(in srgb, ${colorValue(highlight.color)} 22%, transparent)`;
                    const emphasized = emphasisByColor.get(emphasisBackground) ?? [];

                    for (const range of highlight.emphasis) {
                        emphasized.push(...this.paintRectangles(Math.max(bounds.start, range.from), Math.min(bounds.end, range.to), [row]));
                    }

                    emphasisByColor.set(emphasisBackground, emphasized);
                }
            }
        }

        return [
            ...[...byBackground].map(([background, rects]) => ({ className: 'se-line-highlight', rects, background })),
            ...[...emphasisByColor].map(([background, rects]) => ({ className: 'se-line-emphasis', rects, background }))
        ];
    }

    renderCode(container: HTMLElement, text: string, options: EditorCodeBlockOptions): void {
        renderCodeBlock(
            container,
            text,
            options.tokens === undefined ? this.tokens.tokenizeText(text.split(/\r?\n/)) : options.tokens,
            this.settings.tabSize,
            options
        );
    }

    onChangeMarkHover(listener: (hover: EditorChangeMarkHover | null) => void): () => void {
        return subscribe(this.changeListeners, listener);
    }

    onAttributionHover(listener: (hover: EditorAttributionHover | null) => void): () => void {
        return subscribe(this.attributionListeners, listener);
    }

    /* The bar is three pixels wide, so the pointer finds it a few pixels to either side. */
    private wireAttribution(): void {
        this.gutter.addEventListener('pointermove', (event) => {
            this.attributionPointer = { x: event.clientX, y: event.clientY };
            this.refreshAttributionHover();
            this.changePointer = event.pointerType === 'touch' ? null : { x: event.clientX, y: event.clientY };
            this.refreshChangeHover();
        });

        this.gutter.addEventListener('pointerleave', () => {
            this.attributionPointer = null;
            this.refreshAttributionHover();
            this.changePointer = null;
            this.refreshChangeHover();
        });
    }

    private refreshAttributionHover(): void {
        const next = this.attributionPointer === null ? null : this.attributionUnder(this.attributionPointer.x, this.attributionPointer.y);
        const before = this.attributionHover;

        if (before === next || (before !== null && next !== null && before.id === next.id && sameRect(before.rect, next.rect))) {
            return;
        }

        this.attributionHover = next;
        emit(this.attributionListeners, next);
    }

    private refreshChangeHover(): void {
        const next = this.changePointer === null ? null : this.changeUnder(this.changePointer.x, this.changePointer.y);
        const before = this.changeHover;

        if (
            before === next ||
            (before !== null &&
                next !== null &&
                before.layer === next.layer &&
                before.line === next.line &&
                before.mark.kind === next.mark.kind &&
                before.mark.startLine === next.mark.startLine &&
                before.mark.endLine === next.mark.endLine &&
                sameRect(before.rect, next.rect))
        ) {
            return;
        }

        this.changeHover = next;
        emit(this.changeListeners, next);
    }

    private changeUnder(clientX: number, clientY: number): EditorChangeMarkHover | null {
        if (this.changeLayers.size === 0) {
            return null;
        }

        const point = this.contentPoint(clientX, clientY);
        const fromEdge = this.viewport.scrollLeft - point.x;

        if (fromEdge < -ATTRIBUTION_REACH || fromEdge > ATTRIBUTION_REACH + 5 || point.y < 0 || point.y > this.layout.height) {
            return null;
        }

        const { owners } = this.resolvedChanges();
        const under = this.layout.rowAt(point.y);
        const rows = [under, this.layout.rowAt(Math.max(0, point.y - 8)), this.layout.rowAt(Math.min(this.layout.height, point.y + 8))];
        let picked: { hover: EditorChangeMarkHover; distance: number } | null = null;
        const origin = this.viewport.getBoundingClientRect?.();
        const scale = origin ? this.screenScale(origin) : { x: 1, y: 1 };
        const right = (origin?.left ?? 0) + this.gutterWidth * scale.x;

        for (const row of rows) {
            if (row.kind !== 'text') {
                continue;
            }

            const owner = owners.get(row.line);

            if (owner === undefined || this.runLines(this.highlights, row.line, row.line).get(row.line)?.bar !== undefined) {
                continue;
            }

            const mark = this.changeLayers.get(owner.layer)?.[owner.index];

            if (mark === undefined) {
                continue;
            }

            const deleted = mark.kind === 'deleted';
            const boundary = this.layout.rowForLine(row.line).top;
            const distance = Math.abs(point.y - (deleted ? boundary : row.top + row.height / 2));

            // A removal straddles the row boundary; its upper half belongs to the preceding row's space.
            if (deleted ? distance > 4 + ATTRIBUTION_REACH : row !== under) {
                continue;
            }

            if (picked !== null && picked.distance <= distance) {
                continue;
            }

            const top = (origin?.top ?? 0) + ((deleted ? boundary - 4 : row.top) - this.viewport.scrollTop) * scale.y;
            picked = {
                distance,
                hover: {
                    layer: owner.layer,
                    line: row.line + 1,
                    mark: {
                        kind: mark.kind,
                        startLine: this.model.positionAt(mark.from).line + 1,
                        endLine: this.model.positionAt(Math.max(mark.from, mark.to)).line + 1
                    },
                    rect: { left: right - (deleted ? 5 : ATTRIBUTION_WIDTH) * scale.x, right, top, bottom: top + (deleted ? 8 : row.height) * scale.y }
                }
            };
        }

        return picked?.hover ?? null;
    }

    private attributionUnder(clientX: number, clientY: number): EditorAttributionHover | null {
        if (this.attribution.size === 0) {
            return null;
        }

        const point = this.contentPoint(clientX, clientY);
        const fromEdge = this.gutterWidth - (point.x + this.gutterWidth - this.viewport.scrollLeft);

        if (fromEdge < -ATTRIBUTION_REACH || fromEdge > ATTRIBUTION_REACH + ATTRIBUTION_WIDTH || point.y < 0 || point.y > this.layout.height) {
            return null;
        }

        const row = this.layout.rowAt(point.y);

        if (row.kind !== 'text') {
            return null;
        }

        const bar = this.runLines(this.attribution, row.line, row.line).get(row.line);

        if (bar === undefined) {
            return null;
        }

        const origin = this.viewport.getBoundingClientRect?.();
        const scale = origin ? this.screenScale(origin) : { x: 1, y: 1 };
        const right = (origin?.left ?? 0) + this.gutterWidth * scale.x;
        const top = (origin?.top ?? 0) + (row.top - this.viewport.scrollTop) * scale.y;

        return { id: bar.id, rect: { left: right - ATTRIBUTION_WIDTH * scale.x, top, right, bottom: top + row.height * scale.y } };
    }

    /* The first and last line in view, zero-based. */
    visibleLines(): { first: number; last: number } {
        const top = this.scrollTop;

        return { first: this.layout.rowAt(top).line, last: this.layout.rowAt(top + this.viewportHeight).line };
    }

    /* A problem's tick says what the problem is when the pointer rests on it, and a press goes to it. The rest of the track lets the pointer through. */
    private wireOverview(): void {
        const tickOf = (event: Event): HTMLElement | null => closestElement(event.target, '.se-tick[data-offset]');

        this.overview.addEventListener('pointerover', (event) => {
            const tick = tickOf(event);
            const title = tick?.getAttribute('data-title');

            if (tick === null || !title) {
                this.tickTip.hidden = true;

                return;
            }

            this.tickTip.textContent = title;
            this.tickTip.style.top = tick.style.top;
            this.tickTip.hidden = false;
        });

        this.overview.addEventListener('pointerout', () => {
            this.tickTip.hidden = true;
        });

        this.overview.addEventListener('pointerdown', (event) => {
            const tick = tickOf(event);

            if (tick !== null) {
                event.preventDefault();
                this.jumpTo(Number(tick.getAttribute('data-offset')));
            }
        });
    }

    /* Puts the caret on an offset, in the middle of the view, and gives the editor the keyboard. */
    private jumpTo(offset: number): void {
        this.model.setSelections([{ anchor: offset, head: offset }]);
        this.revealOffset(offset, 'center');
        this.focus();
    }

    /* The find matches and the changes as ticks in the scroll track, redrawn when what they stand on changes. */
    private paintOverview(): void {
        const trackHeight = this.viewportHeight;
        const matches = this.find.matches;
        const current = this.find.current;
        const alike = this.selectionOccurrences();
        const key = `${this.revision}|${this.changeVersion}|${this.markerVersion}|${this.todos.version}|${this.layout.height}|${trackHeight}|${matches.length}|${current}|${matches[0]?.from}|${matches.at(-1)?.from}|${this.selectionOccurrenceCache.key}`;

        if (key === this.overviewKey) {
            return;
        }

        this.overviewKey = key;
        const spans: OverviewSpan[] = [];

        const rowTop = (line: number): number => this.layout.rowForLine(line).top;

        const rowBottom = (line: number): number => {
            const row = this.layout.rowForLine(line);

            return row.top + row.height;
        };

        for (const { kind, start, end } of this.resolvedChanges().runs) {
            spans.push({ kind, top: rowTop(start), bottom: kind === 'deleted' ? rowTop(start) : rowBottom(end) });
        }

        for (const marker of this.markers) {
            if (marker.severity !== 'hint' && marker.to > marker.from) {
                const start = this.model.positionAt(marker.from).line;
                const end = this.model.positionAt(marker.to).line;

                spans.push({
                    kind: marker.severity,
                    top: rowTop(start),
                    bottom: rowBottom(end),
                    offset: marker.from,
                    ...(marker.message === undefined ? {} : { title: marker.message })
                });
            }
        }

        for (const todo of this.todos.marks) {
            if (todo.line < this.model.getLineCount()) {
                spans.push({ kind: 'todo', top: rowTop(todo.line), bottom: rowBottom(todo.line), offset: todo.from, title: todo.text });
            }
        }

        for (const range of alike) {
            const line = this.model.positionAt(range.from).line;
            spans.push({ kind: 'occurrence', top: rowTop(line), bottom: rowBottom(line) });
        }

        matches.forEach((match, index) => {
            const line = this.model.positionAt(match.from).line;
            spans.push({ kind: index === current ? 'find-current' : 'find', top: rowTop(line), bottom: rowBottom(line) });
        });

        paintOverview(this.overview, overviewTicks(spans, this.layout.height, trackHeight));
    }

    setBlocks(blocks: readonly EditorBlock[] | null): void {
        this.outline.setProvided(blocks, this.model);
        this.render();
    }

    onScope(listener: (scope: readonly EditorBlock[]) => void): () => void {
        return subscribe(this.scopeListeners, listener);
    }

    private announceScope(): void {
        const line = this.model.positionAt(this.model.getPrimary().head).line;

        const scope = scopeChain(this.outline.blocks(this.model), line).map((block): EditorBlock => ({
            startLine: block.startLine + 1,
            endLine: block.endLine + 1,
            name: block.name!,
            ...(block.kind === undefined ? {} : { kind: block.kind })
        }));

        const key = scope.map((block) => `${block.startLine}:${block.endLine}:${block.name}:${block.kind ?? ''}`).join('|');

        if (key === this.scopeKey) {
            return;
        }

        this.scopeKey = key;
        emit(this.scopeListeners, scope);
    }

    private stickyLimit(): number {
        return Math.min(STICKY_MAX_LINES, Math.floor(this.viewportHeight / this.layout.metrics.lineHeight / STICKY_ROW_SHARE));
    }

    private stickyAt(scrollTop: number): StickyPlacement[] {
        if (this.settings.stickyScroll === false) {
            return [];
        }

        const { layout } = this;

        const bottomOf = (line: number): number => {
            const row = layout.rowForLine(line);

            return row.top + row.height;
        };

        return stickyPlacements(this.outline.blocks(this.model), scrollTop, layout.metrics.lineHeight, this.stickyLimit(), {
            top: (line) => layout.rowForLine(line).top,
            bottom: bottomOf,
            startsRow: (line) => {
                const row = layout.rowForLine(line);

                return row.kind === 'text' && row.line === line;
            }
        });
    }

    private stickyHeightAt(scrollTop: number): number {
        return scrollTop <= 0 ? 0 : stickyCover(this.stickyAt(scrollTop), this.layout.metrics.lineHeight);
    }

    /* Pins the headers of the blocks that have scrolled out of sight above the first visible line, and pushes the last one out as its block ends. */
    private paintSticky(): void {
        const lineHeight = this.layout.metrics.lineHeight;
        const placements = this.scrollTop <= 0 ? [] : this.stickyAt(this.scrollTop);

        const entries = placements.map((placement): StickyEntry => {
            const row = this.layout.rowForLine(placement.block.startLine) as TextRow;

            return {
                line: placement.block.startLine,
                label: this.lineNumberLabel(placement.block.startLine),
                geometry: this.layout.geometry(row),
                tokens: this.styledTokensOf(placement.block.startLine)
            };
        });

        const changed =
            entries.length !== this.stickyEntries.length ||
            entries.some((entry, index) => {
                const before = this.stickyEntries[index]!;

                return entry.line !== before.line || entry.label !== before.label || entry.geometry !== before.geometry || entry.tokens !== before.tokens;
            });

        this.sticky.hidden = entries.length === 0;
        this.sticky.style.setProperty('--se-scroll-left', `${this.scrollLeft}px`);
        this.sticky.style.width = `${this.clientWidth}px`;

        if (changed) {
            this.stickyEntries = entries;
            paintSticky(this.sticky, entries, lineHeight);
        }

        this.sticky.style.height = `${stickyCover(placements, lineHeight)}px`;

        placements.forEach((placement, index) => {
            const row = this.sticky.children[index] as HTMLElement | undefined;

            if (row) {
                row.style.transform = placement.offset === 0 ? '' : `translateY(${placement.offset}px)`;
                row.style.zIndex = String(placements.length - index);
            }
        });
    }

    /* A click on a pinned header: the caret goes to it and it scrolls into place under the headers of the blocks around it. */
    jumpToHeader(line: number, depth: number): void {
        const bounds = this.model.getLine(line);
        const indent = bounds.text.length - bounds.text.trimStart().length;
        this.model.setSelections([{ anchor: bounds.start + indent, head: bounds.start + indent }]);
        this.moveTop(Math.max(0, this.layout.rowForLine(line).top - depth * this.layout.metrics.lineHeight));
        this.render();
    }

    setGutterAction(action: EditorGutterAction | null): void {
        if (action?.line === this.gutterAction?.line && action?.label === this.gutterAction?.label) {
            return;
        }

        this.gutterAction = action;
        this.invalidate();
    }

    onGutterAction(listener: (line: number) => void): () => void {
        return subscribe(this.gutterActionListeners, listener);
    }

    setGutterMarkers(owner: string, markers: readonly EditorGutterMarker[]): void {
        const before = this.gutterMarkers.get(owner) ?? [];

        if (
            before.length === markers.length &&
            before.every(
                (marker, index) =>
                    marker.id === markers[index]!.id &&
                    marker.line === markers[index]!.line &&
                    marker.label === markers[index]!.label &&
                    marker.icon === markers[index]!.icon &&
                    marker.pressed === markers[index]!.pressed
            )
        ) {
            return;
        }

        if (markers.length === 0) {
            this.gutterMarkers.delete(owner);
        } else {
            this.gutterMarkers.set(owner, markers);
        }

        this.invalidate();
    }

    onGutterMarker(listener: (id: string) => void): () => void {
        return subscribe(this.gutterMarkerListeners, listener);
    }

    gutterMarkerIdOf(target: EventTarget | null): string | null {
        return closestElement(target, '[data-gutter-marker]')?.dataset.gutterMarker ?? null;
    }

    pressGutterMarker(id: string): void {
        emit(this.gutterMarkerListeners, id);
    }

    /* One marker per line: where two owners mark the same line, the owner that sorts first stays. */
    private markersByLine(): ReadonlyMap<number, EditorGutterMarker> {
        const byLine = new Map<number, EditorGutterMarker>();

        for (const owner of [...this.gutterMarkers.keys()].sort()) {
            for (const marker of this.gutterMarkers.get(owner)!) {
                if (!byLine.has(marker.line)) {
                    byLine.set(marker.line, marker);
                }
            }
        }

        return byLine;
    }

    gutterActionLineOf(target: EventTarget | null): number | null {
        const button = closestElement(target, '[data-gutter-action]');

        return button ? Number(button.dataset.gutterAction) : null;
    }

    pressGutterAction(line: number): void {
        emit(this.gutterActionListeners, line);
    }

    foldLineOf(target: EventTarget | null): number | null {
        const button = closestElement(target, '[data-fold-line]');

        return button ? Number(button.dataset.foldLine) : null;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.cancelScroll();
        this.find.dispose();
        this.subscription.dispose();
        this.resizeObserver?.disconnect();
        this.blockObserver?.disconnect();
        clearTimeout(this.bracketTimer);
        clearTimeout(this.foldTimer);
        this.todos.dispose();
        clearTimeout(this.colorTimer);
        clearTimeout(this.noticeTimer);
        clearTimeout(this.liveTimer);
        clearTimeout(this.caretTimer);

        if (this.frame !== undefined) {
            this.document.defaultView?.cancelAnimationFrame?.(this.frame);
        }

        this.findListeners.clear();
        this.scopeListeners.clear();
        this.viewListeners.clear();
        this.lineHeightListeners.clear();
        this.hoverListeners.clear();
        this.inlayHoverListeners.clear();
        this.gutterActionListeners.clear();
        this.gutterMarkerListeners.clear();
        this.gutterMarkers.clear();
        this.tracked.clear();
        this.remoteCarets = [];
        this.lineActions.clear();

        for (const key of [...this.actionElements.keys()]) {
            this.removeActionElement(key);
        }

        this.attribution.clear();
        this.highlights.clear();
        this.attributionListeners.clear();
        this.changeListeners.clear();
        this.painter.clear();
        this.root.remove();
    }
}
