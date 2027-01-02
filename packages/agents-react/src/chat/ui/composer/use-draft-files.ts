import { isChatImage, type ChatAttachmentUpload, type ProviderCapabilities } from '@adecore/agent-contracts';
import { EditorView } from '@codemirror/view';
import { useEffect, useRef, useState, type DragEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import type { Referable } from '../../../host/references';
import { filesOf, readAttachments } from '../../attachments';
import { pasteBecomesAttachment, pastedTextName } from '../../guards';
import { carriesMentions, droppedMentions, pastedMentions, readClipboardChips, type ReferenceToken } from '../../mentions';
import type { ComposerInputHandle } from '../ComposerInput';
import {
    copyWithChipsFromEditor,
    dispatchPaste,
    IMAGE_PILL_DRAG_TYPE,
    pastePills,
    pasteWithChips,
    readClipboardPills,
    readImagePillDrag,
    withPastedChips,
    type PasteChoices
} from './chip-paste';
import { checkDraftRoom } from './image-field';
import { insertAtPlaceHeld, lastPlaceHeld, mentionImage, refusedAtPlaceHeld, releasePlace, reservePlace } from './insert';
import type { ComposerDraft } from './use-composer-draft';

function takesDrop(types: readonly string[]): boolean {
    return types.includes('Files') || types.includes(IMAGE_PILL_DRAG_TYPE) || carriesMentions(types);
}

/* The card turns dropped files and paths into attachments and chips; CodeMirror would also paste their text at the drop point. */
export const LEAVE_DROPS_TO_THE_CARD = EditorView.domEventHandlers({
    drop: (event) => event.dataTransfer !== null && takesDrop([...event.dataTransfer.types])
});

/*
 * Whether the one file on the clipboard is a picture of the text beside it, as office apps add to
 * copied cells or words. A copied picture comes without text, and a copied file without markup.
 */
function picturesItsText(data: DataTransfer, files: readonly File[]): boolean {
    return files.length === 1 && files[0]!.type.startsWith('image/') && data.getData('text/plain').trim() !== '' && data.getData('text/html').trim() !== '';
}

/* Files a person added that are still being read. */
interface Import {
    id: string;
    count: number;
    bytes: number;
    /* Says the import is over before its files were read: taken back, or left behind with its draft. Whatever waits on it goes on. */
    gone(): void;
}

/*
 * The files being read for one draft. Everything in here belongs to that draft: when the box holds
 * another one, the reads of the old one are left behind at once. They no longer count toward the
 * limits, hold up no read of the new draft, and whatever they come to changes nothing for it.
 */
interface Imports {
    serial: number;
    /* The draft these are for. */
    generation: number;
    /* What is being read, which counts toward the limits until it is in the draft, taken back or left behind. */
    reading: Map<string, Import>;
    /* Each import waits for the ones before it, so files reach the draft in the order they were given. */
    last: Promise<void>;
    /* What was read while the editor was away, such as in a hidden view, kept until it is back. Null uploads are a read that failed. */
    parked: Array<{ entry: Import; uploads: ChatAttachmentUpload[] | null }>;
}

/* Runs something with a flag up, and takes the flag down whatever comes of it. */
function whileSet<T>(flag: RefObject<boolean>, run: () => T): T {
    flag.current = true;

    try {
        return run();
    } finally {
        flag.current = false;
    }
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
    draft: { draft, setDraft, setText, generation, generationNow, noteBusy },
    inputRef,
    setNotice,
    skills,
    referables,
    referenceChips
}: DraftFilesInput) {
    const { t } = useTranslation('agent-chat');
    const { isApplePlatform } = useChatHost();
    const [dragging, setDragging] = useState(false);
    // How many imports are still being read, and for which draft: a send waits for the ones of the draft it sends.
    const [readingFor, setReadingFor] = useState({ generation: 0, count: 0 });
    const reading = readingFor.generation === generation ? readingFor.count : 0;
    // How many imports were started, and how many never reached the draft: a failed read, one taken back, one whose place or draft went.
    const [started, setStarted] = useState(0);
    const [lost, setLost] = useState(0);
    const imports = useRef<Imports>({ serial: 0, generation: 0, reading: new Map(), last: Promise.resolve(), parked: [] });
    // True while this hook itself puts files in the editor, so its own change is not taken for a person's edit.
    const landing = useRef(false);
    // A paste event says nothing about the keys behind it, so the key that asked for text inline is remembered here.
    const pasteInline = useRef(false);

    /* Paths dragged in from a list of files. With no mention query to insert into, they land at the end of the prompt. */
    const addMentions = (paths: string[]): void => {
        const fresh = paths.filter((path) => path !== '');

        if (fresh.length === 0 || capabilities?.mentions === false) {
            return;
        }

        const appended = fresh.map((path) => `@${path}`).join(' ');
        // An answer that is still empty keeps its line, which then takes them.
        const before = draft.text.slice(0, Math.max(draft.text.trimEnd().length, draft.quotes?.at(-1)?.answer.from ?? 0));
        setText(`${before}${before === '' || before.endsWith('\n') ? '' : ' '}${appended} `, [
            ...draft.mentions,
            ...fresh.filter((path) => !draft.mentions.includes(path))
        ]);
    };

    /* Says what is being read and for which draft, where a message that comes back reads it at once. */
    const noteReads = (): void => {
        const entries = [...imports.current.reading.values()];

        noteBusy({
            reads: {
                generation: imports.current.generation,
                count: entries.reduce((count, entry) => count + entry.count, 0),
                bytes: entries.reduce((bytes, entry) => bytes + entry.bytes, 0)
            }
        });
    };

    /*
     * Leaves behind what was being read for a draft the box no longer holds, and says how many files
     * that were. Asked before anything reads or changes the imports, so none of it ever acts on the
     * reads of another draft.
     */
    const leaveOldDraft = (): number => {
        const held = imports.current;

        if (held.generation === generationNow.current) {
            return 0;
        }

        const left = [...held.reading.values()];
        held.generation = generationNow.current;
        held.reading = new Map();
        held.last = Promise.resolve();
        held.parked = [];
        noteReads();

        for (const entry of left) {
            entry.gone();
        }

        return left.reduce((count, entry) => count + entry.count, 0);
    };

    /* The same, for whatever a person does or a read comes to: they hear that the files of the old draft were not added. */
    const keepToDraft = (): void => {
        const files = leaveOldDraft();

        if (files > 0) {
            setNotice(t('attachments.draftGone', { count: files }));
        }
    };

    /*
     * Files a person adds. Each gets a pill where it was pasted or dropped, or at the caret for the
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

        keepToDraft();
        const { serial, reading: underway } = imports.current;

        // Beside what the draft holds and what it promised to files still being read, which the editor keeps with their places.
        const checked = checkDraftRoom(
            held,
            incoming.map((file) => ({ name: file.name, mime: file.type, bytes: file.size, file }))
        );

        if (checked.rejected[0]) {
            setNotice(t('composer.notice.rejected', { name: checked.rejected[0].name || t('composer.notice.thatFile'), reason: checked.rejected[0].reason }));
        }

        if (checked.accepted.length === 0) {
            return;
        }

        const files = checked.accepted.map((entry) => entry.file);
        let gone = (): void => undefined;

        const left = new Promise<null>((resolve) => {
            gone = () => resolve(null);
        });

        const entry: Import = {
            id: `import-${serial + 1}`,
            count: files.length,
            bytes: checked.accepted.reduce((bytes, accepted) => bytes + accepted.bytes, 0),
            gone
        };

        input.edit((state) => reservePlace(state, entry.id, at, { count: entry.count, bytes: entry.bytes }));

        imports.current.serial = serial + 1;
        underway.set(entry.id, entry);
        noteReads();
        setReadingFor({ generation: imports.current.generation, count: underway.size });
        setStarted(serial + 1);

        const read = readAttachments(files).then(
            (uploads) => ({ uploads }),
            (): { uploads: ChatAttachmentUpload[] | null } => ({ uploads: null })
        );

        // In the order they were given. An import that was taken back or left behind lets the next one go on without its read.
        imports.current.last = imports.current.last
            .then(() => Promise.race([read, left]))
            .then((result) => {
                if (result !== null) {
                    landRef.current(entry, result.uploads);
                }
            });
    };

    /* An import is over: it no longer counts toward the limits, and one that never reached the draft is counted as lost. */
    const settle = (entry: Import, landed: boolean): void => {
        if (!imports.current.reading.delete(entry.id)) {
            return;
        }

        entry.gone();
        noteReads();
        setReadingFor({ generation: imports.current.generation, count: imports.current.reading.size });

        if (!landed) {
            setLost((count) => count + 1);
        }
    };

    /*
     * Puts files that were read into the draft they were added to, at the place held for them. They
     * land nowhere else: not in another draft that took the box meanwhile, and not at a place that is
     * gone. Null uploads are a read that failed.
     */
    const land = (entry: Import, uploads: ChatAttachmentUpload[] | null): void => {
        keepToDraft();

        // Taken back with the undo key while it was read, or read for a draft the box no longer holds.
        if (!imports.current.reading.has(entry.id)) {
            return;
        }

        const input = inputRef.current;

        // The editor is away, as in a hidden view. It holds the place still, so this waits until it is back.
        if (input === null) {
            imports.current.parked.push({ entry, uploads });

            return;
        }

        // The editor reports each of these changes while it is made; marked, so none of them is taken for a person's edit.
        const edit = (change: Parameters<ComposerInputHandle['edit']>[0]): boolean => whileSet(landing, () => input.edit(change));

        // Asked of the draft as it stands now: a paste or an undo may have brought a file back while these were read.
        const held = input.state();
        const refused = uploads === null || held === null ? null : refusedAtPlaceHeld(held, entry.id, uploads);

        if (uploads === null) {
            edit(() => releasePlace(entry.id));
            settle(entry, false);
            setNotice(t('composer.notice.unreadable'));
        } else if (refused !== null) {
            // None of them goes in, so the draft stays whole, and the person hears which file found no room.
            edit(() => releasePlace(entry.id));
            settle(entry, false);
            setNotice(t('composer.notice.rejected', { name: refused.name || t('composer.notice.thatFile'), reason: refused.reason }));
        } else if (edit((state) => insertAtPlaceHeld(state, entry.id, uploads))) {
            settle(entry, true);
        } else {
            settle(entry, false);
            // Pictures alone are called that; as soon as another file is among them they are files.
            setNotice(
                t(uploads.every(isChatImage) ? 'attachments.image.placeGone' : 'attachments.file.placeGone', {
                    count: uploads.length
                })
            );
        }
    };

    // The chain of reads outlives the render that started it, so it lands through the latest of these.
    const landRef = useRef(land);

    useEffect(() => {
        landRef.current = land;
    });

    // Runs again when a hidden view is shown, after the editor is back: what was read meanwhile lands now.
    useEffect(() => {
        for (const { entry, uploads } of imports.current.parked.splice(0)) {
            landRef.current(entry, uploads);
        }
    }, []);

    /*
     * Lets go of the place held last while its files are still being read, which is what an undo means
     * then: the paste never happened, and nothing typed before it is undone. Its files stop counting
     * toward the limits at once, and are dropped when they come in. False when no place is held.
     */
    const cancelImport = (): boolean => {
        keepToDraft();
        const input = inputRef.current;
        const id = input?.state() ? lastPlaceHeld(input.state()!) : null;
        const entry = id === null ? undefined : imports.current.reading.get(id);

        if (id === null || input === null || !input.edit(() => releasePlace(id))) {
            return false;
        }

        if (entry !== undefined) {
            settle(entry, false);
        }

        return true;
    };

    /* Names a file of the draft once more, at a place in the text or at the caret. */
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

        if (pasted.length > 0 && !picturesItsText(data, pasted)) {
            addFiles(pasted);

            return true;
        }

        const choices: PasteChoices = {
            skills,
            referables,
            referenced: [...draft.chats, ...draft.references],
            held: { mentions: draft.mentions, skills: draft.skills, references: referenceChips },
            mentions: capabilities?.mentions !== false
        };

        const inline = pasteInline.current;
        pasteInline.current = false;
        const clip = data.getData('text/plain');
        // Before anything reads the text: pills copied in this draft are pills of the same files again.
        const pills = readClipboardPills(data);
        const named = pills === null ? null : pastePills(view.state, pills);

        if (named !== null) {
            const copied = readClipboardChips(data);

            if (copied === null) {
                view.dispatch(named);
            } else {
                const chips = dispatchPaste(view, named, copied, choices);
                setDraft((current) => withPastedChips(current, chips, choices));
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
            const chips = pasteWithChips(view, clip, readClipboardChips(data), choices);

            if (chips === null) {
                return false;
            }

            // After the editor's own change, which reads the draft as it was rendered.
            setDraft((current) => withPastedChips(current, chips, choices));

            return true;
        }

        // The paste still replaces what was selected; the pill of the file the text became takes its place.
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

    return { dragging, reading, started, lost, landing, dropTarget, addFiles, cancelImport, nameImage, noteKey, onPaste, onCopy };
}
