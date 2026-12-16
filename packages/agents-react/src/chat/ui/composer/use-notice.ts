import { shortcut, type Shortcut } from '@adecore/ui';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../../transport';
import type { HeldMessage } from '../../returned-messages';
import type { ImagesChange } from './image-field';

const NOTICE_MS = 4000;
// Long enough to read the line and reach for its button.
const ACTION_NOTICE_MS = 5000;

/* An error is what went wrong; info is something the composer did that the person should know. */
export type NoticeTone = 'error' | 'info';

/* What a person can do about a notice, such as taking back what it reports. */
export interface NoticeAction {
    label: string;
    /* The key that does the same, shown beside the label. */
    kbd?: Shortcut;
    run(): void;
}

export interface ComposerNotice {
    notice: string | null;
    tone: NoticeTone;
    action: NoticeAction | null;
    setNotice(notice: string | null, tone?: NoticeTone, action?: NoticeAction): void;
    /* Takes a notice with an action away, since what it offered no longer holds; any other notice stays. */
    dismissAction(): void;
    showError(error: unknown): void;
}

interface Shown {
    text: string;
    tone: NoticeTone;
    action: NoticeAction | null;
}

/* The key the editor undoes with, which a notice shows beside the button that does the same. */
export const UNDO_SHORTCUT = shortcut('Mod+Z');

/*
 * What to tell a person about a step that took files or pills out of the draft, and whether an undo
 * brings them back. Null for a step there is nothing to say about.
 */
export function imagesChangeNotice(change: ImagesChange, t: TFunction<'agent-chat'>): { text: string; undoable: boolean } | null {
    const [gone] = change.removed;

    if (change.removed.length > 1) {
        return { text: t('attachments.image.composer.removedMany', { count: change.removed.length }), undoable: true };
    }

    if (gone !== undefined) {
        if (gone.n === null) {
            return { text: t('attachments.image.composer.removedFile', { name: gone.upload.name }), undoable: true };
        }

        // Taken out by its own control, the places in the text went with it; taken out of the text, the place was the edit.
        return {
            text:
                change.by === 'file' && gone.places > 0
                    ? t('attachments.image.removedNamed', { n: gone.n, count: gone.places })
                    : t('attachments.image.removed', { n: gone.n }),
            undoable: true
        };
    }

    const [left] = change.stillNamed;

    return left === undefined ? null : { text: t('attachments.image.composer.stillNamed', { n: left.n, count: left.left }), undoable: false };
}

/*
 * What to say about a message that waits beside the box, and whether it can be put back now. While a
 * queued message is open the box is that message, so nothing is put back until it is done with.
 */
export function heldMessageNotice(held: HeldMessage, editingQueued: boolean, t: TFunction<'agent-chat'>): { text: string; restorable: boolean } {
    if (editingQueued) {
        return { text: t('attachments.image.composer.heldWhileEditing'), restorable: false };
    }

    if (held.why === 'busy') {
        return { text: t(held.kind === 'unsent' ? 'attachments.image.composer.notSentWaits' : 'attachments.image.composer.heldWaits'), restorable: true };
    }

    if (held.asked) {
        return { text: t('attachments.image.composer.restoreDoesNotFit', { count: held.count }), restorable: true };
    }

    return { text: t(held.kind === 'unsent' ? 'attachments.image.composer.notSentHeld' : 'attachments.image.composer.heldDoesNotFit'), restorable: true };
}

/* A line under the box that says what went wrong or what was done, gone again after a few seconds. */
export function useNotice(): ComposerNotice {
    const [shown, setShown] = useState<Shown | null>(null);

    useEffect(() => {
        if (!shown) {
            return;
        }

        const timer = setTimeout(() => setShown(null), shown.action === null ? NOTICE_MS : ACTION_NOTICE_MS);

        return () => clearTimeout(timer);
    }, [shown]);

    const setNotice = (notice: string | null, tone: NoticeTone = 'error', action?: NoticeAction): void =>
        setShown(notice ? { text: notice, tone, action: action ?? null } : null);

    return {
        notice: shown?.text ?? null,
        tone: shown?.tone ?? 'error',
        action: shown?.action ?? null,
        setNotice,
        dismissAction: () => setShown((current) => (current?.action === null ? current : null)),
        showError: (error) => setNotice(errorMessage(error))
    };
}
