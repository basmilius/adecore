import { useContext, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useChatScope } from '../../../scope';
import { EMPTY_DRAFT, giveBackUnsent, joinDraftText, readDraft, takeDraftOffers, writeDraft, type ChatDraft } from '../../drafts';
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
    /* How many of its files stand in the way. */
    count: number;
}

interface DraftState {
    draft: ChatDraft;
    generation: number;
    held: HeldMessage[];
    returned: number;
}

export interface ComposerDraft {
    draft: ChatDraft;
    /* Changes the draft the box holds: text, picks, a quote, files. For another draft altogether, `replace`. */
    setDraft: Dispatch<SetStateAction<ChatDraft>>;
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
     * Puts a message back in the box above what it holds, or keeps it in `held` when its files do not
     * fit. One step, so two messages that come back at once never both count on the same room.
     */
    giveBack(message: ChatDraft, kind?: HeldMessage['kind'], asked?: boolean): void;
    held: readonly HeldMessage[];
    /* How many unsent messages were put back in the box, for whoever says so. */
    returned: number;
    removeQuote(): void;
    /* Takes a file out with every pill that names it, by the key of its upload, as a step the editor can undo. */
    removeAttachment(key: string): void;
}

function given(state: DraftState, message: ChatDraft, kind: HeldMessage['kind'], asked: boolean): DraftState {
    const back = giveBackUnsent(state.draft, message);
    const others = state.held.filter((entry) => entry.draft !== message);

    if (back.rejected.length > 0) {
        return { ...state, held: [...others, { draft: message, kind, asked, count: back.rejected.length }] };
    }

    return { ...state, draft: back.draft, held: others, returned: kind === 'unsent' ? state.returned + 1 : state.returned };
}

/* The chat's unsent prompt, kept in storage as it changes and open to text, quotes and messages handed in from outside. */
export function useComposerDraft(chatId: string, inputRef: RefObject<ComposerInputHandle | null>): ComposerDraft {
    const scope = useChatScope();
    const [state, setState] = useState<DraftState>(() => ({ draft: readDraft(chatId), generation: 0, held: [], returned: 0 }));
    const { draft } = state;
    const latest = useRef(draft);
    const generationNow = useRef(0);
    const heldNow = useRef(state.held);
    const registerQuoteTaker = useContext(QuoteTakerContext);

    const setDraft: Dispatch<SetStateAction<ChatDraft>> = (action) => {
        setState((current) => ({ ...current, draft: typeof action === 'function' ? action(current.draft) : action }));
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
                setState((current) => ({ ...current, draft: { ...current.draft, text: joinDraftText(current.draft.text, offered) } }));
                inputRef.current?.focus();
            }),
        [chatId, inputRef]
    );

    useEffect(
        () =>
            registerQuoteTaker?.((selected, itemId) => {
                setState((current) => ({ ...current, draft: { ...current.draft, quote: selected, quoteSource: itemId } }));
                inputRef.current?.focus();
            }),
        [registerQuoteTaker, inputRef]
    );

    // A message that comes back for this chat reaches whichever composer is on screen. One that waits here goes back
    // to wait for the next composer when this one leaves, so neither a remount nor a hidden stretch loses it.
    useEffect(() => {
        const key = scope.keyOf(chatId);
        const stop = takeReturnedMessages(key, (message, kind) => setState((current) => given(current, message, kind, false)));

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

    // The lists themselves, not copies: the editor knows a list it reported when it gets it back.
    const setImages = (images: DraftImages): void => {
        setDraft((current) => ({ ...current, attachments: images.attachments as ChatDraft['attachments'], imageRefs: images.refs as ChatDraft['imageRefs'] }));
    };

    const replace = (next: ChatDraft): void => {
        generationNow.current += 1;
        const generation = generationNow.current;
        setState((current) => ({ ...current, draft: next, generation }));
    };

    const giveBack = (message: ChatDraft, kind: HeldMessage['kind'] = 'unsent', asked = false): void => {
        setState((current) => given(current, message, kind, asked));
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
        setImages,
        replace,
        clear: () => replace(EMPTY_DRAFT),
        generation: state.generation,
        generationNow,
        giveBack,
        held: state.held,
        returned: state.returned,
        removeQuote,
        removeAttachment
    };
}
