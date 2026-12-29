import type { ChatAttachment, ChatAttachmentKind, ChatAttachmentUpload, ChatQuote, ChatUserItem } from '@adecore/agent-contracts';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import { useChatScope } from '../../../scope';
import { useChatRow } from '../../../state/chats';
import { readStoredAttachments } from '../../attachments';
import { draftWithLineFeeds, sameQuotes, sentDraft, takeBackIntoDraft, type ChatDraft } from '../../drafts';
import { readableLabels } from '../../image-refs';
import { quotesAsDraft } from '../../quote';
import type { ComposerDraft } from './use-composer-draft';

// How many sent prompts the arrow keys walk back through, per chat.
const PROMPT_HISTORY = 50;

export interface PromptHistory {
    /* Whether a prompt was recalled and the box still holds it unedited. */
    recalled(text: string): boolean;
    /* Walks one prompt back (-1) or forward (1); false when there is nothing to walk through. */
    recall(direction: -1 | 1): boolean;
    /* Leaves a recalled prompt in the box as a draft of its own. */
    forget(): void;
    /* Leaves the walk and puts back what the box held before it; false when no prompt was recalled. */
    leave(): boolean;
    /* Forgets the walk once the text no longer is the recalled prompt. */
    edited(text: string): void;
}

interface SentPrompt {
    id: string;
    text: string;
    quotes?: ChatQuote[];
    picks: Pick<ChatDraft, 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'>;
    attachments: readonly ChatAttachment[];
}

function sentPrompt(item: ChatUserItem): SentPrompt {
    return {
        id: item.id,
        text: item.text,
        ...(item.quotes === undefined ? {} : { quotes: item.quotes }),
        picks: {
            mentions: item.mentions ?? [],
            skills: item.skills ?? [],
            chats: item.chats ?? [],
            references: item.references ?? [],
            // The text spells each pick by the name it was sent under, which a rename since would not find.
            ...(item.referenceNames === undefined ? {} : { referenceNames: item.referenceNames })
        },
        attachments: item.attachments ?? []
    };
}

interface Walk {
    index: number;
    /* The draft the box holds for the recalled prompt; any other is an edit, or something that came in from outside. */
    shown: ChatDraft;
    /* What the box held when the walk began, which it holds again once the walk is left. */
    before: ChatDraft;
}

/* Whether the box still holds a recalled prompt as it was put there, without an edit, a quote or a message that came back. */
function stillShows(draft: ChatDraft, shown: ChatDraft): boolean {
    return draft.text === shown.text && sameQuotes(draft.quotes, shown.quotes) && draft.attachments.length === shown.attachments.length;
}

/*
 * A sent prompt as the box takes it, beside what it held before the walk. With its files read back, its
 * labels are pills on them again; without, or when they would not fit, its labels read as words.
 */
function recalledDraft(
    before: ChatDraft,
    prompt: SentPrompt,
    uploads: ChatAttachmentUpload[] | null,
    wordOf: (kind: ChatAttachmentKind, n: number) => string
): ChatDraft {
    if (uploads !== null) {
        const named = takeBackIntoDraft(before, { ...sentDraft(prompt, uploads), ...prompt.picks });

        if (named.rejected.length === 0) {
            return named.draft;
        }
    }

    const words = quotesAsDraft(readableLabels(prompt.text, prompt.attachments, wordOf, prompt.quotes));

    return takeBackIntoDraft(before, { ...prompt.picks, ...words, attachments: [] }).draft;
}

/* The prompts sent in this chat, for the arrow keys to put back in an empty box with the files they were sent with. */
export function usePromptHistory(chatId: string, box: Pick<ComposerDraft, 'draft' | 'setDraft' | 'latest'>): PromptHistory {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const order = useChatRow(chatId, (row) => row?.order);
    const items = useChatRow(chatId, (row) => row?.structure);
    const [begun, setWalk] = useState<Walk | null>(null);
    // Leaving a walk puts the box back, so a walk is over once the box holds anything a person would lose by that.
    const walk = begun !== null && stillShows(box.draft, begun.shown) ? begun : null;
    // Counted up by every step and every end of a walk, so files read back late land only on the step that asked for them.
    const steps = useRef(0);
    // The files read back during this walk, by message, so a step back and forth reads them once.
    const read = useRef(new Map<string, ChatAttachmentUpload[]>());

    const prompts: SentPrompt[] = [];

    for (const id of order ?? []) {
        const item = items?.[id];

        if (item?.kind === 'user') {
            prompts.push(sentPrompt(item));
        }
    }

    // Walking back further than this is faster with the timeline than with the arrow key.
    const history = prompts.slice(-PROMPT_HISTORY);

    const wordOf = (kind: ChatAttachmentKind, n: number): string => t(kind === 'image' ? 'attachments.image.label' : 'attachments.file.label', { n });

    const end = (): void => {
        steps.current += 1;
        read.current.clear();
        setWalk(null);
    };

    const show = (index: number): void => {
        const prompt = history[index]!;
        const before = walk?.before ?? box.draft;
        const step = steps.current + 1;
        steps.current = step;

        const put = (uploads: ChatAttachmentUpload[] | null): ChatDraft => {
            // As the box will hold it, or a prompt with other line ends would read as edited at once.
            const draft = draftWithLineFeeds(recalledDraft(before, prompt, uploads, wordOf));

            setWalk({ index, shown: draft, before });
            box.setDraft(draft);

            return draft;
        };

        const known = read.current.get(prompt.id);
        const words = put(known ?? null);

        if (known !== undefined || prompt.attachments.length === 0) {
            return;
        }

        // The words stay when the files cannot be read back, such as once the host let go of them.
        void readStoredAttachments((attachment) => host.attachments.read(scope.id, chatId, attachment.id), prompt.attachments).then(
            (uploads) => {
                if (steps.current === step && stillShows(box.latest.current, words)) {
                    read.current.set(prompt.id, uploads);
                    put(uploads);
                }
            },
            () => undefined
        );
    };

    const leave = (): boolean => {
        if (walk === null) {
            return false;
        }

        end();
        box.setDraft(walk.before);

        return true;
    };

    const recall = (direction: -1 | 1): boolean => {
        if (history.length === 0) {
            return false;
        }

        const next = walk === null ? (direction === -1 ? history.length - 1 : null) : walk.index + direction;

        if (next === null || next >= history.length) {
            leave();

            return true;
        }

        if (next < 0) {
            return true;
        }

        show(next);

        return true;
    };

    return {
        recalled: (text) => walk !== null && text === walk.shown.text,
        recall,
        forget: end,
        leave,
        edited: (text) => {
            if (begun !== null && text !== begun.shown.text) {
                end();
            }
        }
    };
}
