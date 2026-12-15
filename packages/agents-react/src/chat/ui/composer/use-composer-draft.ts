import { useContext, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { EMPTY_DRAFT, joinDraftText, readDraft, takeDraftOffers, writeDraft, type ChatDraft } from '../../drafts';
import type { DraftImages } from '../../image-refs';
import type { ComposerInputHandle } from '../ComposerInput';
import { QuoteTakerContext } from '../quote-selection';
import { removeFile } from './insert';

export interface ComposerDraft {
    draft: ChatDraft;
    setDraft: Dispatch<SetStateAction<ChatDraft>>;
    /* Taking a queued message back waits on the machine, and what was typed meanwhile is what it merges with. */
    latest: RefObject<ChatDraft>;
    /* The mentions and skills default to the draft's own as last rendered. */
    setText(next: string, mentions?: string[], skills?: string[]): void;
    /* Takes over the files and ranges the editor reports; they live there, and the draft keeps a picture of them. */
    setImages(images: DraftImages): void;
    clear(): void;
    removeQuote(): void;
    /* Takes a file out with every pill that names it, by the key of its upload, as a step the editor can undo. */
    removeAttachment(key: string): void;
}

/* The chat's unsent prompt, kept in storage as it changes and open to text and quotes handed in from outside. */
export function useComposerDraft(chatId: string, inputRef: RefObject<ComposerInputHandle | null>): ComposerDraft {
    const [draft, setDraft] = useState<ChatDraft>(() => readDraft(chatId));
    const latest = useRef(draft);
    const registerQuoteTaker = useContext(QuoteTakerContext);

    useEffect(() => {
        latest.current = draft;
        writeDraft(chatId, draft);
    }, [chatId, draft]);

    useEffect(
        () =>
            takeDraftOffers(chatId, (offered) => {
                setDraft((current) => ({ ...current, text: joinDraftText(current.text, offered) }));
                inputRef.current?.focus();
            }),
        [chatId, inputRef]
    );

    useEffect(
        () =>
            registerQuoteTaker?.((selected, itemId) => {
                setDraft((current) => ({ ...current, quote: selected, quoteSource: itemId }));
                inputRef.current?.focus();
            }),
        [registerQuoteTaker, inputRef]
    );

    const setText = (next: string, mentions = draft.mentions, chosen = draft.skills): void => {
        setDraft((current) => ({ ...current, text: next, mentions, skills: chosen }));
    };

    // The lists themselves, not copies: the editor knows a list it reported when it gets it back.
    const setImages = (images: DraftImages): void => {
        setDraft((current) => ({ ...current, attachments: images.attachments as ChatDraft['attachments'], imageRefs: images.refs as ChatDraft['imageRefs'] }));
    };

    const clear = (): void => {
        setDraft(EMPTY_DRAFT);
    };

    const removeQuote = (): void => {
        setDraft((current) => ({ ...current, quote: '', quoteSource: null }));
        inputRef.current?.focus();
    };

    const removeAttachment = (key: string): void => {
        inputRef.current?.edit((state) => removeFile(state, key));
    };

    return { draft, setDraft, latest, setText, setImages, clear, removeQuote, removeAttachment };
}
