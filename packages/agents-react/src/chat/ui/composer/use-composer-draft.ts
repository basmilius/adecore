import { useContext, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useChatScope } from '../../../scope';
import { EMPTY_DRAFT, giveBackUnsent, joinDraftText, readDraft, takeDraftOffers, writeDraft, type ChatDraft, type ReservedRoom } from '../../drafts';
import type { DraftImages } from '../../image-refs';
import { returnMessage, takeReturnedMessages, type ReturnedKind } from '../../returned-messages';
import type { ComposerInputHandle } from '../ComposerInput';
import { QuoteTakerContext } from '../quote-selection';
import { removeFile } from './insert';

/* A message that came back and waits beside the box, because its files do not fit in it yet. */
export interface HeldMessage {
    draft: ChatDraft;
    /* A send the host did not take, or a message taken out of the queue. */
    kind: ReturnedKind;
    /* A person asked for it back and it still did not fit. */
    asked: boolean;
    /* Why it waits: the box was in the middle of something when it came back, or its files do not fit. */
    why: 'busy' | 'full';
    /* How many of its files stand in the way, for one that does not fit. */
    count: number;
}

/*
 * What the box is in the middle of, kept up by whoever does it, at the moment it starts and ends. A
 * message that comes back reads it there and then: it joins a box that is quiet, and waits beside one
 * that is not, since what is under way was meant for the draft as it stands.
 */
export interface ComposerBusy {
    /* A send waits for files that are still being read. */
    sendWaits: boolean;
    /* A queued message is open in the box, which is then that message and no draft. */
    editsQueued: boolean;
    /* The files still being read, for which draft, and the room they take once they are in. */
    reads: ReservedRoom & { generation: number };
}

interface DraftState {
    draft: ChatDraft;
    generation: number;
    version: number;
    held: HeldMessage[];
    returned: number;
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
    /* Takes over the files and ranges the editor reports; they live there, and the draft keeps a picture of them. */
    setImages(images: DraftImages): void;
    /*
     * Puts another draft in the box: an empty one after a send, a queued message opened to edit, what
     * the box held before that. What was under way for the old one (a file still being read, a send
     * that waited for it, an undo) does not carry over.
     */
    replace(next: ChatDraft): void;
    clear(): void;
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
    noteBusy(change: Partial<ComposerBusy>): void;
    /*
     * Puts a message back in the box above what it holds, or keeps it whole in `held`: when the box is
     * in the middle of something and nobody asked for the message, and when its files do not fit. One
     * step, so two messages that come back at once never both count on the same room.
     */
    giveBack(message: ChatDraft, kind?: HeldMessage['kind'], asked?: boolean): void;
    held: readonly HeldMessage[];
    /* How many unsent messages were put back in the box, for whoever says so. */
    returned: number;
    removeQuote(): void;
    /* Takes a file out with every pill that names it, by the key of its upload, as a step the editor can undo. */
    removeAttachment(key: string): void;
}

function given(state: DraftState, message: ChatDraft, kind: HeldMessage['kind'], asked: boolean, mayJoin: boolean, reserved: ReservedRoom): DraftState {
    const others = state.held.filter((entry) => entry.draft !== message);

    if (!mayJoin) {
        return { ...state, held: [...others, { draft: message, kind, asked: false, why: 'busy', count: 0 }] };
    }

    const back = giveBackUnsent(state.draft, message, reserved);

    if (back.rejected.length > 0) {
        return { ...state, held: [...others, { draft: message, kind, asked, why: 'full', count: back.rejected.length }] };
    }

    return {
        ...state,
        draft: back.draft,
        version: state.version + 1,
        held: others,
        returned: kind === 'unsent' ? state.returned + 1 : state.returned
    };
}

/*
 * Hands a message to the box as it is at this moment. It joins only a box that is quiet: no send that
 * waits, no queued message open in it, no file being read. A person who asks for it gets it in a box
 * that waits for a send or a file too, which then is no longer the draft that send was for. Nothing
 * joins a queued message that is open: the box is that message then, and the one that came back
 * belongs to the draft under it.
 */
function handBack(
    setState: Dispatch<SetStateAction<DraftState>>,
    busy: ComposerBusy,
    generation: number,
    message: ChatDraft,
    kind: HeldMessage['kind'],
    asked: boolean
): void {
    const reading = busy.reads.generation === generation ? busy.reads : { count: 0, bytes: 0 };
    const quiet = !busy.sendWaits && !busy.editsQueued && reading.count === 0;
    const mayJoin = asked ? !busy.editsQueued : quiet;
    const reserved = { count: reading.count, bytes: reading.bytes };

    setState((state) => given(state, message, kind, asked, mayJoin, reserved));
}

/* The chat's unsent prompt, kept in storage as it changes and open to text, quotes and messages handed in from outside. */
export function useComposerDraft(chatId: string, inputRef: RefObject<ComposerInputHandle | null>): ComposerDraft {
    const scope = useChatScope();
    const [state, setState] = useState<DraftState>(() => ({ draft: readDraft(chatId), generation: 0, version: 0, held: [], returned: 0 }));
    const { draft } = state;
    const latest = useRef(draft);
    const generationNow = useRef(0);
    const busy = useRef<ComposerBusy>({ sendWaits: false, editsQueued: false, reads: { generation: 0, count: 0, bytes: 0 } });
    const heldNow = useRef(state.held);
    const registerQuoteTaker = useContext(QuoteTakerContext);

    const setDraft: Dispatch<SetStateAction<ChatDraft>> = (action) => {
        setState((current) => ({ ...current, version: current.version + 1, draft: typeof action === 'function' ? action(current.draft) : action }));
    };

    useEffect(() => {
        latest.current = draft;
        writeDraft(chatId, draft);
    }, [chatId, draft]);

    useEffect(() => {
        heldNow.current = state.held;
    }, [state.held]);

    useEffect(
        () =>
            takeDraftOffers(chatId, (offered) => {
                setState((current) => ({
                    ...current,
                    version: current.version + 1,
                    draft: { ...current.draft, text: joinDraftText(current.draft.text, offered) }
                }));
                inputRef.current?.focus();
            }),
        [chatId, inputRef]
    );

    useEffect(
        () =>
            registerQuoteTaker?.((selected, itemId) => {
                setState((current) => ({ ...current, version: current.version + 1, draft: { ...current.draft, quote: selected, quoteSource: itemId } }));
                inputRef.current?.focus();
            }),
        [registerQuoteTaker, inputRef]
    );

    // A message that comes back for this chat reaches whichever composer is on screen. One that waits here goes back
    // to wait for the next composer when this one leaves, so neither a remount nor a hidden stretch loses it.
    useEffect(() => {
        const key = scope.keyOf(chatId);
        const stop = takeReturnedMessages(key, (message, kind, asked) => handBack(setState, busy.current, generationNow.current, message, kind, asked));

        return () => {
            stop();

            for (const entry of heldNow.current) {
                returnMessage(key, entry.draft, entry.kind);
            }
        };
    }, [scope, chatId]);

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
            draft: { ...current.draft, attachments: images.attachments as ChatDraft['attachments'], imageRefs: images.refs as ChatDraft['imageRefs'] }
        }));
    };

    const replace = (next: ChatDraft): void => {
        generationNow.current += 1;
        const generation = generationNow.current;
        setState((current) => ({ ...current, draft: next, generation, version: current.version + 1 }));
    };

    const giveBack = (message: ChatDraft, kind: HeldMessage['kind'] = 'unsent', asked = false): void => {
        handBack(setState, busy.current, generationNow.current, message, kind, asked);
    };

    const noteBusy = (change: Partial<ComposerBusy>): void => {
        busy.current = { ...busy.current, ...change };
    };

    const removeQuote = (): void => {
        setDraft((current) => ({ ...current, quote: '', quoteSource: null }));
        inputRef.current?.focus();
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
        generation: state.generation,
        generationNow,
        version: state.version,
        noteBusy,
        giveBack,
        held: state.held,
        returned: state.returned,
        removeQuote,
        removeAttachment
    };
}
