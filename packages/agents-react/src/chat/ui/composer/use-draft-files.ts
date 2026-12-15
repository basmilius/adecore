import type { ProviderCapabilities } from '@adecore/agent-contracts';
import { EditorView } from '@codemirror/view';
import { useRef, useState, type DragEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import type { Referable } from '../../../host/references';
import { checkAttachmentLimits, filesOf, isImageFile, readAttachments, uploadBytes } from '../../attachments';
import { pasteBecomesAttachment, pastedTextName } from '../../guards';
import { carriesMentions, droppedMentions, pastedMentions, readClipboardChips, type ReferenceToken } from '../../mentions';
import type { ComposerInputHandle } from '../ComposerInput';
import {
    copyWithChipsFromEditor,
    IMAGE_PILL_DRAG_TYPE,
    pastePills,
    pasteWithChips,
    readClipboardPills,
    readImagePillDrag,
    withPastedChips,
    type PasteChoices
} from './chip-paste';
import { imagesOf } from './image-field';
import { insertAtPlaceHeld, insertFiles, lastPlaceHeld, mentionImage, releasePlace, reservePlace } from './insert';
import type { ComposerDraft } from './use-composer-draft';

function takesDrop(types: readonly string[]): boolean {
    return types.includes('Files') || types.includes(IMAGE_PILL_DRAG_TYPE) || carriesMentions(types);
}

/* The card turns dropped files and paths into attachments and chips; CodeMirror would also paste their text at the drop point. */
export const LEAVE_DROPS_TO_THE_CARD = EditorView.domEventHandlers({
    drop: (event) => event.dataTransfer !== null && takesDrop([...event.dataTransfer.types])
});

interface Imports {
    serial: number;
    /* What is being read, which counts toward the limits until it is in the draft or dropped. */
    reading: Map<string, { count: number; bytes: number }>;
    /* Each import waits for the ones before it, so files reach the draft in the order they were given. */
    last: Promise<void>;
}

interface DraftFilesInput {
    capabilities: ProviderCapabilities | undefined;
    providerName: string | undefined;
    writable: boolean;
    draft: ComposerDraft;
    inputRef: RefObject<ComposerInputHandle | null>;
    setNotice(notice: string): void;
    /* The skills there are and what `#` points at, which a paste makes chips of. */
    skills: readonly string[];
    referables: readonly Referable[];
    /* The draft's `#` picks under the names the text spells them by. */
    referenceChips: readonly ReferenceToken[];
}

/*
 * What reaches the draft besides typing: files as attachments, each picture with a pill at the place
 * it was pasted, dropped or picked for, dragged paths as mentions, a long paste as a file of its own,
 * and the chips and pills a copy carried or a pasted text spells.
 */
export function useDraftFiles({
    capabilities,
    providerName,
    writable,
    draft: { draft, setDraft, setText },
    inputRef,
    setNotice,
    skills,
    referables,
    referenceChips
}: DraftFilesInput) {
    const { t } = useTranslation('agent-chat');
    const { isApplePlatform } = useChatHost();
    const [dragging, setDragging] = useState(false);
    // How many imports are still being read; a send waits for them.
    const [reading, setReading] = useState(0);
    const imports = useRef<Imports>({ serial: 0, reading: new Map(), last: Promise.resolve() });
    // A paste event says nothing about the keys behind it, so the key that asked for text inline is remembered here.
    const pasteInline = useRef(false);

    /* Paths dragged in from a list of files. With no mention query to insert into, they land at the end of the prompt. */
    const addMentions = (paths: string[]): void => {
        const fresh = paths.filter((path) => path !== '');

        if (fresh.length === 0 || capabilities?.mentions === false) {
            return;
        }

        const appended = fresh.map((path) => `@${path}`).join(' ');
        const before = draft.text.replace(/\s+$/, '');
        setText(before === '' ? `${appended} ` : `${before} ${appended} `, [...draft.mentions, ...fresh.filter((path) => !draft.mentions.includes(path))]);
    };

    /*
     * Files a person adds. A picture gets a pill where it was pasted or dropped, or at the caret for the
     * file picker. That place is held before the files are read and only taken once they are, so a
     * read that fails leaves what was selected there, and one whose place went meanwhile is dropped.
     */
    const addFiles = (incoming: File[], at?: number | null): void => {
        const input = inputRef.current;
        const held = input?.state();

        if (incoming.length === 0 || !input || !held) {
            return;
        }

        if (capabilities?.attachments === false) {
            setNotice(t('composer.notice.noAttachments', { agent: providerName ?? t('composer.notice.thisAgent') }));

            return;
        }

        const { serial, reading: underway } = imports.current;
        const current = imagesOf(held).uploads;
        const waiting = [...underway.values()];

        const checked = checkAttachmentLimits(
            current.length + waiting.reduce((count, entry) => count + entry.count, 0),
            incoming.map((file) => ({ name: file.name, mime: file.type, bytes: file.size, file })),
            current.reduce((bytes, attachment) => bytes + uploadBytes(attachment), 0) + waiting.reduce((bytes, entry) => bytes + entry.bytes, 0)
        );

        if (checked.rejected[0]) {
            setNotice(t('composer.notice.rejected', { name: checked.rejected[0].name || t('composer.notice.thatFile'), reason: checked.rejected[0].reason }));
        }

        if (checked.accepted.length === 0) {
            return;
        }

        const files = checked.accepted.map((entry) => entry.file);
        const id = `import-${serial + 1}`;
        // Only a picture needs a place in the text; any other file joins the draft wherever the caret went meanwhile.
        const placed = files.some(isImageFile);

        if (placed) {
            input.edit((state) => reservePlace(state, id, at));
        }

        imports.current.serial = serial + 1;
        underway.set(id, { count: files.length, bytes: checked.accepted.reduce((bytes, entry) => bytes + entry.bytes, 0) });
        setReading(underway.size);
        const read = readAttachments(files);
        // Marked as handled here; the chain below is what answers a failed read.
        read.catch(() => undefined);

        imports.current.last = imports.current.last
            .then(() => read)
            .then(
                (uploads) => {
                    inputRef.current?.edit((state) => (placed ? insertAtPlaceHeld(state, id, uploads) : insertFiles(state, uploads)));
                },
                () => {
                    inputRef.current?.edit(() => releasePlace(id));
                    setNotice(t('composer.notice.unreadable'));
                }
            )
            .then(() => {
                underway.delete(id);
                setReading(underway.size);
            });
    };

    /*
     * Lets go of the place held last while its files are still being read, which is what an undo means
     * then: the paste never happened, and nothing typed before it is undone. False when no place is held.
     */
    const cancelImport = (): boolean => {
        const input = inputRef.current;
        const id = input?.state() ? lastPlaceHeld(input.state()!) : null;

        return id !== null && input !== null && input.edit(() => releasePlace(id));
    };

    /* Names a picture of the draft once more, at a place in the text or at the caret. */
    const nameImage = (key: string, at?: number | null): void => {
        inputRef.current?.edit((state) => mentionImage(state, key, at));
        inputRef.current?.focus();
    };

    /* Shift with the paste shortcut pastes a large text inline after all; any other key forgets it. */
    const noteKey = (e: KeyboardEvent): void => {
        pasteInline.current = e.shiftKey && e.key.toLowerCase() === 'v' && (isApplePlatform() ? e.metaKey : e.ctrlKey);
    };

    /* Files become attachments and a long text a file of its own; anything else the editor pastes as plain text. */
    const onPaste = (e: ClipboardEvent, view: EditorView): boolean => {
        const data = e.clipboardData;

        if (!data) {
            return false;
        }

        const pasted = filesOf(data);

        if (pasted.length > 0) {
            addFiles(pasted);

            return true;
        }

        const inline = pasteInline.current;
        pasteInline.current = false;
        const clip = data.getData('text/plain');
        // Before anything reads the text: pills copied in this draft are pills of the same pictures again.
        const pills = readClipboardPills(data);
        const named = pills === null ? null : pastePills(view.state, pills);

        if (named !== null) {
            const copied = readClipboardChips(data);
            view.dispatch(named);

            if (copied !== null) {
                const choices: PasteChoices = {
                    skills,
                    referables,
                    referenced: [...draft.chats, ...draft.references],
                    mentions: capabilities?.mentions !== false
                };
                setDraft((current) => withPastedChips(current, copied, choices));
            }

            return true;
        }
        const mentions = capabilities?.mentions === false ? [] : pastedMentions(clip);

        if (mentions.length > 0) {
            // The editor's own change reads the draft as it was rendered, so the mentions join it after that change.
            view.dispatch(view.state.replaceSelection(clip), { scrollIntoView: true, userEvent: 'input.paste' });
            setDraft((current) => ({ ...current, mentions: [...current.mentions, ...mentions.filter((path) => !current.mentions.includes(path))] }));

            return true;
        }

        // Without attachments there is nowhere else for the text to go, so it pastes as it always did.
        if (inline || capabilities?.attachments === false || !pasteBecomesAttachment(clip)) {
            const choices: PasteChoices = {
                skills,
                referables,
                referenced: [...draft.chats, ...draft.references],
                mentions: capabilities?.mentions !== false
            };

            const chips = pasteWithChips(view, clip, readClipboardChips(data), choices);

            if (chips === null) {
                return false;
            }

            // After the editor's own change, which reads the draft as it was rendered.
            setDraft((current) => withPastedChips(current, chips, choices));

            return true;
        }

        // The paste still replaces what was selected; it just puts nothing in its place.
        const { from, to } = view.state.selection.main;

        if (from !== to) {
            view.dispatch({ changes: { from, to }, userEvent: 'delete' });
        }

        const name = pastedTextName(draft.attachments.map((attachment) => attachment.name));
        addFiles([new File([clip], name, { type: 'text/plain' })]);

        return true;
    };

    const onCopy = (e: ClipboardEvent, view: EditorView): boolean => copyWithChipsFromEditor(e, view, draft, referenceChips);

    /* The whole card takes a dropped file, so a layout around it that takes drops of its own leaves it alone. */
    const dropTarget = {
        'data-takes-drop': 'all',
        onDragOver: (e: DragEvent<HTMLDivElement>): void => {
            if (writable && takesDrop([...e.dataTransfer.types])) {
                e.preventDefault();
                e.stopPropagation();
                setDragging(true);
            }
        },
        onDragLeave: (e: DragEvent<HTMLDivElement>): void => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragging(false);
            }
        },
        onDrop: (e: DragEvent<HTMLDivElement>): void => {
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
            // Where it was let go of in the text; anywhere else on the card it goes to the caret.
            const at = inputRef.current?.posAt(e.clientX, e.clientY) ?? null;
            const key = readImagePillDrag(e.dataTransfer);

            if (key !== null) {
                nameImage(key, at);

                return;
            }

            addMentions(droppedMentions(e.dataTransfer));
            addFiles(filesOf(e.dataTransfer), at);
            inputRef.current?.focus();
        }
    };

    return { dragging, reading, dropTarget, addFiles, cancelImport, nameImage, noteKey, onPaste, onCopy };
}
