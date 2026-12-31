import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { useChatScope } from '../../../scope';
import {
    draftWithLineFeeds,
    EMPTY_DRAFT,
    flushDrafts,
    giveBackUnsent,
    readDraft,
    takeDraftOffers,
    takeDraftReplacements,
    withText,
    writeDraft,
    writeDraftSoon,
    type ChatDraft,
    type ReservedRoom
} from '../../drafts';
import type { DraftImages } from '../../image-refs';
import { closeQueuedEdit, noteQueuedEdit, openQueuedEdit, queuedEditOf, queuedEditStamp } from '../../queued-edit';
import { pointsBody, withPoints } from '../../quote';
import {
    askForReturned,
    heldMessages,
    holdReturned,
    mayHaveArrived,
    openTickets,
    settleReturned,
    subscribeHeldMessages,
    takeReturnedMessages,
    type HeldMessage,
    type ReturnedKind
} from '../../returned-messages';
import type { ComposerInputHandle } from '../ComposerInput';
import { QuoteTakerContext } from '../quote-selection';
import { removeFile } from './insert';
import { insertPoints } from './quote-field';

/*
 * What the box is in the middle of, kept up by whoever does it, at the moment it starts and ends. A
 * message that comes back reads it there and then: it joins a box that is quiet, and waits beside one
 * that is not, since what is under way was meant for the draft as it stands.
 */
interface ComposerBusy {
    /* A send waits for files that are still being read. */
    sendWaits: boolean;
    /* A queued message is open in the box, which is then that message and no draft. */
    editsQueued: boolean;
    /* The files still being read, for which draft, and the room they take once they are in. */
    reads: ReservedRoom & { generation: number };
}

/* A queued message open in the box, and the chat's own draft that waits under it. */
interface QueuedEditing {
    messageId: string;
    before: ChatDraft;
}

/* What this composer did with a message that was offered to it: `count` files stood in the way, or none and it is in the draft. */
interface Answer {
    ticket: number;
    count: number;
}

interface DraftState {
    draft: ChatDraft;
    generation: number;
    version: number;
    editing: QueuedEditing | null;
    answered: Answer[];
    returned: number;
    offeredUnder: number;
}

export interface ComposerDraft {
    draft: ChatDraft;
    /* Changes the draft the box holds: text, picks, a quote, files. For another draft altogether, `replace`. */
    setDraft: Dispatch<SetStateAction<ChatDraft>>;
    /* Takes over the text the editor reports after a change made in it. */
    edited(text: string): void;
    /* Taking a queued message back waits on the machine, and what was typed meanwhile is what it merges with. */
    latest: RefObject<ChatDraft>;
    /* The mentions and skills default to the draft's own as last rendered. */
    setText(next: string, mentions?: string[], skills?: string[]): void;
    /* Takes over the files, ranges and quotes the editor reports; they live there, and the draft keeps a picture of them. */
    setImages(images: DraftImages): void;
    /*
     * Puts another draft in the box: an empty one after a send, or after the draft went on the shelf.
     * What was under way for the old one (a file still being read, a send that waited for it, an undo)
     * does not carry over.
     */
    replace(next: ChatDraft): void;
    clear(): void;
    /*
     * The queued message that is open in the box, which is then that message and no draft: storage
     * keeps the chat's own draft, which waits under it. A composer that comes back for the chat finds
     * the edit as the last one left it.
     */
    editing: QueuedEditing | null;
    /*
     * Opens a queued message in the box, over the chat's own draft or over the queued message that was
     * open. Its files are read first, which takes a while: `queuedStamp` is taken before that and handed
     * in here. False, with nothing opened, when the box opened or closed a queued message meanwhile, or
     * when this composer is no longer on screen: the edit of a chat is its next composer's by then.
     */
    queuedStamp(): number;
    openQueued(messageId: string, message: ChatDraft, stamp: number): boolean;
    /*
     * Ends the edit. `cancel` puts the chat's own draft back in the box. `save` leaves the box empty:
     * the message is on its way to the machine, and whoever saves it hands that draft back once the
     * machine answered.
     */
    closeQueued(how: 'cancel' | 'save'): void;
    /* Which draft the box holds, counted up by every `replace`. The ref reads it at once, for what finishes later. */
    generation: number;
    generationNow: RefObject<number>;
    /*
     * Counted up by every change of the draft that did not come from the editor itself: text put in
     * from outside, a pick, a quote, a message that came back, another draft. A send that waits for a
     * file was asked for the draft as it stood, and this is how it knows that draft is still the one.
     */
    version: number;
    /* Says what the box is in the middle of, at the moment that starts or ends, for a message that comes back then. */
    noteBusy(change: Partial<Pick<ComposerBusy, 'sendWaits' | 'reads'>>): void;
    /*
     * The messages that came back for this chat and wait beside the box, oldest first. They are kept
     * with the chat and not with this composer, so they wait on when it leaves.
     */
    held: readonly HeldMessage[];
    /* A person asks for a message that waits: it goes above what the box holds, or waits on when its files do not fit. */
    putBack(message: HeldMessage): void;
    /* How many unsent messages were put back in the box, for whoever says so. */
    returned: number;
    /* How many offered texts joined the draft under an open queued message, where nobody sees them arrive. */
    offeredUnder: number;
    /* Takes a file out with every pill that names it, by the key of its upload, as a step the editor can undo. */
    removeAttachment(key: string): void;
}

const NO_READS: ReservedRoom = { count: 0, bytes: 0 };

/*
 * Puts a message that came back above what the box holds, or leaves the draft as it is when its files
 * do not fit. One step of the draft's own state, so two messages that come back at once never both
 * count on the same room. What it did is kept under the offer's ticket, for the chat to hear once this
 * is drawn, and an offer is answered once however often it is made.
 */
function given(state: DraftState, ticket: number, message: ChatDraft, kind: ReturnedKind, reserved: ReservedRoom, open: readonly number[]): DraftState {
    // An answer the chat heard and settled is of no use any more.
    const answered = state.answered.filter((answer) => open.includes(answer.ticket));

    if (answered.some((answer) => answer.ticket === ticket)) {
        return state;
    }

    const back = giveBackUnsent(state.draft, message, reserved);

    if (back.rejected.length > 0) {
        return { ...state, answered: [...answered, { ticket, count: back.rejected.length }] };
    }

    return {
        ...state,
        draft: back.draft,
        version: state.version + 1,
        answered: [...answered, { ticket, count: 0 }],
        returned: kind === 'unsent' ? state.returned + 1 : state.returned
    };
}

/*
 * The entrance of the box: whatever draft a step leaves holds line feeds alone, as the editor does,
 * so its ranges and the selection the editor is given stand inside the text it draws.
 */
function entered(state: DraftState): DraftState {
    const draft = draftWithLineFeeds(state.draft);

    return draft === state.draft ? state : { ...state, draft };
}

/* The chat's unsent prompt, kept in storage as it changes and open to text, quotes and messages handed in from outside. */
export function useComposerDraft(chatId: string, inputRef: RefObject<ComposerInputHandle | null>): ComposerDraft {
    const scope = useChatScope();
    const key = scope.keyOf(chatId);

    const [state, setEntered] = useState<DraftState>(() => {
        const own = readDraft(chatId);
        // A queued message the last composer of this chat left open is open again, over the draft storage kept under it.
        const open = queuedEditOf(key);

        return entered({
            draft: open?.now ?? own,
            generation: 0,
            version: 0,
            editing: open === undefined ? null : { messageId: open.messageId, before: own },
            answered: [],
            returned: 0,
            offeredUnder: 0
        });
    });

    // The one way a draft gets into the box, from wherever it comes.
    const setState = (next: (current: DraftState) => DraftState): void => setEntered((current) => entered(next(current)));

    const { draft, editing } = state;
    const latest = useRef(draft);
    // A queued message open in the box is no draft of the chat: storage keeps the one that waits under it.
    const own = editing === null ? draft : editing.before;
    // What storage has or is about to get. A box that opens holds the draft it just read, and a canvas opens many at once.
    const stored = useRef(own);
    const generationNow = useRef(0);
    const busy = useRef<ComposerBusy>({ sendWaits: false, editsQueued: editing !== null, reads: { generation: 0, count: 0, bytes: 0 } });
    const registerQuoteTaker = useContext(QuoteTakerContext);
    // Whether this composer is the one on screen for its chat. What finishes after it left changes nothing the chat keeps.
    const onScreen = useRef(false);

    useEffect(() => {
        onScreen.current = true;

        return () => {
            onScreen.current = false;
        };
    }, []);

    const held = useSyncExternalStore(
        (listener) => subscribeHeldMessages(key, listener),
        () => heldMessages(key)
    );

    const setDraft: Dispatch<SetStateAction<ChatDraft>> = (action) => {
        setState((current) => ({ ...current, version: current.version + 1, draft: typeof action === 'function' ? action(current.draft) : action }));
    };

    useEffect(() => {
        latest.current = draft;

        if (stored.current !== own) {
            stored.current = own;
            writeDraftSoon(chatId, own);
        }

        if (editing !== null) {
            noteQueuedEdit(key, editing.messageId, draft);
        }
    }, [chatId, key, draft, own, editing]);

    // A draft that waits for storage is written when the chat changes, the composer unmounts or the page hides.
    useEffect(() => {
        const flushHidden = (): void => {
            if (document.visibilityState === 'hidden') {
                flushDrafts();
            }
        };

        window.addEventListener('pagehide', flushDrafts);
        window.addEventListener('beforeunload', flushDrafts);
        document.addEventListener('visibilitychange', flushHidden);

        return () => {
            window.removeEventListener('pagehide', flushDrafts);
            window.removeEventListener('beforeunload', flushDrafts);
            document.removeEventListener('visibilitychange', flushHidden);
            flushDrafts();
        };
    }, [chatId]);

    // What this composer did with a message that came back, said to the chat in the same step that draws it: from here
    // on the message is in the draft, or waits beside the box with the files that stand in its way.
    useLayoutEffect(() => {
        for (const answer of state.answered) {
            if (answer.count === 0) {
                settleReturned(key, answer.ticket);
            } else {
                holdReturned(key, answer.ticket, 'full', answer.count);
            }
        }
    }, [key, state.answered]);

    useEffect(
        () =>
            takeDraftOffers(chatId, (offered) => {
                const joined = (under: ChatDraft): ChatDraft => withText(under, offered);

                setState((current) =>
                    current.editing === null
                        ? { ...current, version: current.version + 1, draft: joined(current.draft) }
                        : {
                              ...current,
                              editing: { ...current.editing, before: joined(current.editing.before) },
                              offeredUnder: current.offeredUnder + 1
                          }
                );

                // The focus in a queued message would say the text went there.
                if (!busy.current.editsQueued) {
                    inputRef.current?.focus();
                }
            }),
        [chatId, inputRef]
    );

    // Storage has it already. The focus stays where it is: a person may be typing somewhere else when it comes.
    useEffect(
        () =>
            takeDraftReplacements(chatId, (next) => {
                if (busy.current.editsQueued) {
                    setState((current) => (current.editing === null ? current : { ...current, editing: { ...current.editing, before: next } }));

                    return;
                }

                generationNow.current += 1;
                const generation = generationNow.current;
                setState((current) => ({ ...current, draft: next, generation, version: current.version + 1 }));
            }),
        [chatId]
    );

    useEffect(
        () =>
            registerQuoteTaker?.((quotes, itemId) => {
                const points = pointsBody(quotes, itemId);

                // In the editor it is a step of the history, at the caret; without one on screen it goes under the text.
                if (inputRef.current?.edit((state) => insertPoints(state, points)) !== true) {
                    setState((current) => ({
                        ...current,
                        version: current.version + 1,
                        draft: { ...current.draft, ...withPoints(current.draft, points, current.draft.text.length) }
                    }));
                }

                inputRef.current?.focus();
            }),
        [registerQuoteTaker, inputRef]
    );

    /*
     * A message that comes back for this chat is offered to whichever composer is on screen, as the box
     * is at that moment. It joins only a box that is quiet: no send that waits, no queued message open
     * in it, no file being read. A person who asks for it gets it in a box that waits for a send or a
     * file too, which then is no longer the draft that send was for. Nothing joins a queued message
     * that is open: the box is that message then, and the one that came back belongs to the draft
     * under it.
     *
     * Whatever it does with the message is said to the chat, which keeps it until it is in a draft: that
     * it waits at once, and that it joined in the step that draws it. That step is taken there and then,
     * so the message is in the editor and in storage before the next key is pressed. Only a message
     * that waited for this composer to be on screen joins with its first draw, which is under way.
     */
    useEffect(() => {
        let arriving = true;

        const stop = takeReturnedMessages(key, (ticket, message, kind, asked) => {
            const now = busy.current;
            const reading = now.reads.generation === generationNow.current ? now.reads : NO_READS;
            const quiet = !now.sendWaits && !now.editsQueued && reading.count === 0;

            // Nobody knows whether it arrived: it waits whole beside the box, and only a person puts it back.
            if (!asked && mayHaveArrived(kind)) {
                holdReturned(key, ticket, 'unsure');

                return;
            }

            if (asked ? now.editsQueued : !quiet) {
                holdReturned(key, ticket, 'busy');

                return;
            }

            const reserved = { count: reading.count, bytes: reading.bytes };
            const open = openTickets(key);
            const join = (): void => setState((current) => given(current, ticket, message, kind, reserved, open));

            if (arriving) {
                join();
            } else {
                flushSync(join);
            }
        });

        arriving = false;

        return stop;
    }, [key]);

    const setText = (next: string, mentions = draft.mentions, chosen = draft.skills): void => {
        setDraft((current) => ({ ...current, text: next, mentions, skills: chosen }));
    };

    // What the editor reports is the draft as the person sees it change, so neither of these counts as a change from outside.
    const edited = (text: string): void => {
        setState((current) => ({ ...current, draft: { ...current.draft, text } }));
    };

    // The lists themselves, not copies: the editor knows a list it reported when it gets it back.
    const setImages = (images: DraftImages): void => {
        setState((current) => ({
            ...current,
            draft: {
                ...current.draft,
                attachments: images.attachments as ChatDraft['attachments'],
                imageRefs: images.refs as ChatDraft['imageRefs'],
                quotes: images.quotes as ChatDraft['quotes']
            }
        }));
    };

    const replace = (next: ChatDraft): void => {
        generationNow.current += 1;
        const generation = generationNow.current;

        // Said to storage at once: a composer that leaves before it drew the new draft must not leave the old one there,
        // where a send the host then refuses would come back above its own copy. Under a queued message that is open,
        // storage keeps the chat's own draft.
        if (editing === null) {
            writeDraft(chatId, next);
        }

        setState((current) => ({ ...current, draft: next, generation, version: current.version + 1 }));
    };

    const queuedStamp = (): number => queuedEditStamp(key);

    const openQueued = (messageId: string, message: ChatDraft, stamp: number): boolean => {
        if (!onScreen.current || queuedEditStamp(key) !== stamp) {
            return false;
        }

        generationNow.current += 1;
        const generation = generationNow.current;
        busy.current = { ...busy.current, editsQueued: true };
        openQueuedEdit(key, messageId, message);
        setState((current) => ({
            ...current,
            draft: message,
            // Going from one queued message to another keeps the draft that waits under the first.
            editing: { messageId, before: current.editing?.before ?? current.draft },
            generation,
            version: current.version + 1
        }));

        return true;
    };

    const closeQueued = (how: 'cancel' | 'save'): void => {
        if (editing === null) {
            return;
        }

        generationNow.current += 1;
        const generation = generationNow.current;
        const next = how === 'save' ? EMPTY_DRAFT : editing.before;
        busy.current = { ...busy.current, editsQueued: false };
        closeQueuedEdit(key);

        // Said to storage at once: whoever saves holds the draft from under the edit until the machine answers, and a
        // composer that leaves before it drew the empty box must not find that draft in storage as well.
        if (how === 'save') {
            writeDraft(chatId, next);
        }

        setState((current) => ({ ...current, draft: next, editing: null, generation, version: current.version + 1 }));
    };

    const putBack = (message: HeldMessage): void => {
        askForReturned(key, message.ticket);
    };

    const noteBusy = (change: Partial<Pick<ComposerBusy, 'sendWaits' | 'reads'>>): void => {
        busy.current = { ...busy.current, ...change };
    };

    const removeAttachment = (key: string): void => {
        inputRef.current?.edit((editor) => removeFile(editor, key));
    };

    return {
        draft,
        setDraft,
        latest,
        setText,
        edited,
        setImages,
        replace,
        clear: () => replace(EMPTY_DRAFT),
        editing,
        queuedStamp,
        openQueued,
        closeQueued,
        generation: state.generation,
        generationNow,
        version: state.version,
        noteBusy,
        held,
        putBack,
        returned: state.returned,
        offeredUnder: state.offeredUnder,
        removeAttachment
    };
}
