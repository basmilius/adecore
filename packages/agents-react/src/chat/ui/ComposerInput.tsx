import { useOverlayScrollbars } from '@adecore/ui';
import { undo } from '@codemirror/commands';
import { Compartment, EditorState, Prec, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, placeholder as placeholderText } from '@codemirror/view';
import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { useChatHost } from '../../host/host';
import { withLineFeeds, type DraftImages } from '../image-refs';
import { composerEditorExtensions, externalChange, restartHistory } from './composer/editor';
import { holdsImages, imagesChange, imagesOf, NOTHING_CHANGED, syncFromOutside, type ImagesChange } from './composer/image-field';
import { insertAtSelection, insertSigil } from './composer/insert';
import { quotesOf } from './composer/quote-field';

export interface ComposerInputHandle {
    focus(): void;
    /* Puts the caret at `pos`, clamped to the text, and gives the editor the focus. */
    setCaret(pos: number): void;
    /* Types text in over the selection, or at `at` (`insertAtSelection`), and gives the editor the focus. */
    insert(text: string, at?: number): void;
    /* Types a sigil at the caret (`insertSigil`), which opens its picker, and gives the editor the focus. */
    insertSigil(sigil: string): void;
    /* The editor's own undo, the one its keys run. False when there was nothing to undo. */
    undo(): boolean;
    /* The editor's state as it stands, for what reads more than the text; null before it is on screen. */
    state(): EditorState | null;
    /* Runs a change made from the state as it stands; null changes nothing. False when nothing ran. */
    edit(change: (state: EditorState) => TransactionSpec | null): boolean;
    /* The place in the text under a point of the window, such as where something was dropped; null outside the text. */
    posAt(x: number, y: number): number | null;
}

interface InputSelection {
    from: number;
    to: number;
}

interface ComposerInputProps {
    ref?: Ref<ComposerInputHandle>;
    dictationToolbar?: HTMLElement | null;
    /* An element for a placeholder with markup of its own; keep its reference stable, as with `extensions`. */
    placeholder: string | HTMLElement;
    disabled: boolean;
    tabbable: boolean;
    className?: string;
    /* Keep the reference stable. A new one reconfigures the editor. */
    extensions?: Extension;
    /* Attributes for the editable element, such as its label and the option a menu points at; keep the reference stable. */
    aria?: Readonly<Record<string, string>>;
    /*
     * The text of the draft. The editor holds every line end as a line feed: a text with another kind
     * is drawn with line feeds and reported that way from the first change on, and the ranges handed
     * in beside it are read as counted over the text as given.
     */
    value: string;
    /*
     * The files of the draft, where its text names a picture and what it quotes. The editor is where they live, so hand
     * back what `onImagesChange` reported and keep each list's reference while it did not change. A new
     * list of ranges is a draft set from outside. Without it the editor holds no file.
     */
    images?: DraftImages;
    /*
     * Which draft the editor holds. A new one says the box holds another draft than before, not the
     * same one changed: the places held for files still being read and the undo history go with the
     * old one. Left out, the editor only tells a replaced draft by what it holds.
     */
    draftId?: string | number;
    onChange(text: string, selection: InputSelection, state: EditorState): void;
    /* The files or the ranges changed in the editor, with what the step that changed them took out. */
    onImagesChange?(images: DraftImages, change: ImagesChange): void;
    onSelectionChange?(text: string, selection: InputSelection, state: EditorState): void;
    onBlur?(): void;
    /* An IME composition starts or ends; the text it builds is not in the document until it ends. */
    onComposing?(composing: boolean): void;
    /* Runs before the editor's own keymap; true means the key is handled and its default prevented. */
    onKeyDown?(event: KeyboardEvent, view: EditorView): boolean;
    /* Runs before the editor pastes the plain text itself; true means the paste is handled. */
    onPaste?(event: ClipboardEvent, view: EditorView): boolean;
    /* Runs before the editor copies or cuts the selection itself; true means the event is handled. */
    onCopy?(event: ClipboardEvent, view: EditorView): boolean;
}

const NO_EXTENSIONS: Extension = [];

const NO_ARIA: Readonly<Record<string, string>> = {};

const NO_IMAGES: DraftImages = { attachments: [], refs: [], quotes: [] };

interface Reported extends DraftImages {
    text: string;
    draftId: string | number | undefined;
}

function heldBy(state: EditorState): Required<DraftImages> {
    const { uploads, refs } = imagesOf(state);

    return { attachments: uploads, refs, quotes: quotesOf(state) };
}

/*
 * Brings the editor in line with a draft set from outside, as one change outside its history. The
 * editor then holds the ranges that stand in the new text, which may be fewer than it was handed or
 * moved, and it says so: the draft is a picture of the editor, never a second place they are kept.
 */
function reconcile(
    view: EditorView,
    draft: { value: string; images: DraftImages; draftId: string | number | undefined; handlers: Pick<ComposerInputProps, 'onImagesChange'> },
    reported: RefObject<Reported>
): void {
    const { value: text, images, draftId } = draft;
    const last = reported.current;
    // Another draft altogether, as its owner says: nothing that was under way for the old one lands in this one.
    const another = draftId !== last.draftId;
    let replaced = false;

    if (another || text !== last.text || images.attachments !== last.attachments || images.refs !== last.refs || images.quotes !== last.quotes) {
        const refs = another || images.refs !== last.refs ? images.refs : null;
        const quotes = another || images.quotes !== last.quotes ? (images.quotes ?? []) : null;
        const synced = syncFromOutside(view.state, { text, attachments: images.attachments, refs, quotes }, another);
        reported.current = { ...images, text, draftId };

        if (synced !== null) {
            view.dispatch(synced.spec);

            if (synced.fresh) {
                restartHistory(view);
                replaced = true;
            }
        }
    }

    // Also for a draft that was replaced by one the editor holds as given: whoever offered to undo a step of the old one hears it is gone.
    if (replaced || !holdsImages(view.state, reported.current)) {
        const now = heldBy(view.state);
        reported.current = { ...reported.current, ...now };
        draft.handlers.onImagesChange?.(now, NOTHING_CHANGED);
    }
}

/*
 * A multi-line text field on CodeMirror, controlled by a plain string. The editor draws the text
 * itself, so a decoration may change a font or add padding without walking the caret off its
 * character, which a textarea with a painted layer behind it could not.
 */
export function ComposerInput({
    ref,
    value,
    placeholder,
    disabled,
    tabbable,
    className,
    dictationToolbar,
    extensions = NO_EXTENSIONS,
    aria = NO_ARIA,
    images = NO_IMAGES,
    draftId,
    ...handlers
}: ComposerInputProps) {
    const { dictation } = useChatHost();
    const hostRef = useRef<HTMLDivElement>(null);
    const targetRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    const scrollbars = useOverlayScrollbars(scroller);
    // Activity restarts effects; the immutable editor state carries the caret and undo history.
    const retained = useRef<{ state: EditorState; extensions: Extension | undefined } | null>(null);

    const [compartments] = useState(() => ({
        attributes: new Compartment(),
        editable: new Compartment(),
        placeholder: new Compartment(),
        extensions: new Compartment()
    }));

    const latest = useRef({ value, images, draftId, handlers });
    // What the editor last reported. The parent handing that back is catching up, not setting a value of its own.
    const reported = useRef<Reported>({ ...images, text: value, draftId });

    useLayoutEffect(() => {
        latest.current = { value, images, draftId, handlers };
    });

    useLayoutEffect(() => {
        const host = hostRef.current;

        if (!host) {
            return;
        }

        // As the editor will hold it: it reads every line end as a line feed, and the caret goes at the end of that text.
        const initial = withLineFeeds(latest.current.value).text;
        const previous = retained.current;
        const resume =
            previous !== null && previous.extensions === dictation.composer?.extensions && previous.state.doc.toString() === initial ? previous.state : null;

        const view = new EditorView({
            parent: host,
            state:
                resume ??
                EditorState.create({
                    doc: initial,
                    selection: { anchor: initial.length },
                    extensions: [
                        composerEditorExtensions(),
                        dictation.composer?.extensions ?? [],
                        compartments.attributes.of([]),
                        compartments.editable.of([]),
                        compartments.placeholder.of([]),
                        compartments.extensions.of([]),
                        Prec.highest(
                            EditorView.domEventHandlers({
                                keydown: (event, target) => latest.current.handlers.onKeyDown?.(event, target) ?? false,
                                paste: (event, target) => latest.current.handlers.onPaste?.(event, target) ?? false,
                                copy: (event, target) => latest.current.handlers.onCopy?.(event, target) ?? false,
                                cut: (event, target) => latest.current.handlers.onCopy?.(event, target) ?? false,
                                compositionstart: () => {
                                    latest.current.handlers.onComposing?.(true);

                                    return false;
                                },
                                compositionend: () => {
                                    latest.current.handlers.onComposing?.(false);

                                    return false;
                                }
                            })
                        ),
                        EditorView.updateListener.of((update) => {
                            const current = latest.current.handlers;

                            if (update.focusChanged && !update.view.hasFocus) {
                                current.onBlur?.();
                            }

                            const before = heldBy(update.startState);
                            const now = heldBy(update.state);
                            const files = before.attachments !== now.attachments || before.refs !== now.refs || before.quotes !== now.quotes;

                            if ((!update.docChanged && !update.selectionSet && !files) || update.transactions.some((tr) => tr.annotation(externalChange))) {
                                return;
                            }

                            const text = update.state.doc.toString();
                            const { from, to } = update.state.selection.main;

                            if (update.docChanged) {
                                reported.current = { ...reported.current, text };
                                current.onChange(text, { from, to }, update.state);
                            } else if (update.selectionSet) {
                                current.onSelectionChange?.(text, { from, to }, update.state);
                            }

                            if (files) {
                                reported.current = { ...reported.current, ...now };
                                current.onImagesChange?.(now, imagesChange(update.startState, update.state, update.transactions));
                            }
                        })
                    ]
                })
        });

        viewRef.current = view;
        setScroller(view.scrollDOM);
        retained.current = null;

        // A new editor holds the text and no file yet. The files reach it below as a change of their own rather than
        // as part of its configuration, which would keep every upload it started on for as long as the editor lives.
        if (resume === null) {
            reported.current = { ...NO_IMAGES, text: latest.current.value, draftId: latest.current.draftId };
        }

        // A state kept through a hidden stretch, or a draft read from storage, may hold other ranges than it was handed.
        reconcile(view, latest.current, reported);

        return () => {
            retained.current = { state: view.state, extensions: dictation.composer?.extensions };
            view.destroy();
            viewRef.current = null;
            setScroller(null);
        };
    }, [compartments, dictation.composer?.extensions]);

    useLayoutEffect(() => {
        viewRef.current?.dispatch({
            effects: [
                // CodeMirror turns spellcheck off by default.
                compartments.attributes.reconfigure(EditorView.contentAttributes.of({ ...aria, spellcheck: 'true', tabindex: tabbable ? '0' : '-1' })),
                compartments.editable.reconfigure([EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled)]),
                compartments.placeholder.reconfigure(placeholderText(placeholder)),
                compartments.extensions.reconfigure(extensions)
            ]
        });
    }, [compartments, tabbable, disabled, placeholder, extensions, aria]);

    useLayoutEffect(() => {
        const view = viewRef.current;

        if (view) {
            reconcile(view, { value, images, draftId, handlers: latest.current.handlers }, reported);
        }
    }, [value, images, draftId]);

    useImperativeHandle(
        ref,
        () => ({
            focus: () => viewRef.current?.focus(),
            setCaret: (pos: number) => {
                const view = viewRef.current;

                if (!view) {
                    return;
                }

                view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) }, scrollIntoView: true });
                view.focus();
            },
            insert: (text: string, at?: number) => {
                const view = viewRef.current;

                if (!view) {
                    return;
                }

                view.dispatch(insertAtSelection(view.state, text, at));
                view.focus();
            },
            insertSigil: (sigil: string) => {
                const view = viewRef.current;

                if (!view) {
                    return;
                }

                view.focus();
                view.dispatch(insertSigil(view.state, sigil));
            },
            undo: () => {
                const view = viewRef.current;

                return view !== null && undo(view);
            },
            state: () => viewRef.current?.state ?? null,
            edit: (change) => {
                const view = viewRef.current;
                const spec = view ? change(view.state) : null;

                if (!view || spec === null) {
                    return false;
                }

                view.dispatch(spec);

                return true;
            },
            posAt: (x, y) => (Number.isFinite(x) && Number.isFinite(y) ? (viewRef.current?.posAtCoords({ x, y }) ?? null) : null)
        }),
        []
    );

    const Dictation = dictation.composer?.Control;

    return (
        <div ref={targetRef} className="min-w-0">
            <div className="relative">
                <div ref={hostRef} className={className} />
                {scrollbars}
            </div>
            {Dictation && <Dictation buttonContainer={dictationToolbar} targetRef={targetRef} disabled={disabled} editor={() => viewRef.current} />}
        </div>
    );
}
