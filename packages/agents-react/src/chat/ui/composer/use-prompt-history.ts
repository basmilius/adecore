import { useState } from 'react';
import { useChatScope } from '../../../scope';
import { useChats, type ChatState } from '../../../state/chats';

// How many sent prompts the arrow keys walk back through, per chat.
const PROMPT_HISTORY = 50;

interface SentPrompt {
    text: string;
    mentions: string[];
}

interface RecalledPrompt {
    index: number;
    text: string;
}

function promptHistoryOf(row: ChatState | undefined): SentPrompt[] {
    const prompts: SentPrompt[] = [];

    for (const id of row?.order ?? []) {
        const item = row?.structure[id];

        if (item?.kind === 'user') {
            prompts.push({ text: item.text, mentions: item.mentions ?? [] });
        }
    }

    // Walking back further than this is faster with the timeline than with the arrow key.
    return prompts.slice(-PROMPT_HISTORY);
}

export interface PromptHistory {
    /* Whether a prompt was recalled and the box still holds it unedited. */
    recalled(text: string): boolean;
    /* Walks one prompt back (-1) or forward (1); false when there is nothing to walk through. */
    recall(direction: -1 | 1): boolean;
    /* Leaves a recalled prompt in the box as a draft of its own. */
    forget(): void;
    /* Leaves the walk and empties the box; false when no prompt was recalled. */
    leave(): boolean;
    /* Forgets the walk once the text no longer is the recalled prompt. */
    edited(text: string): void;
}

/* The prompts sent in this chat, for the arrow keys to put back in an empty box. */
export function usePromptHistory(chatId: string, setText: (next: string, mentions?: string[], skills?: string[]) => void): PromptHistory {
    const { keyOf } = useChatScope();
    const [recalledState, setRecalledState] = useState<RecalledPrompt | null>(null);

    const recall = (direction: -1 | 1): boolean => {
        const history = promptHistoryOf(useChats.getState().byKey[keyOf(chatId)]);

        if (history.length === 0) {
            return false;
        }

        const current = recalledState?.index ?? null;
        const next = current === null ? (direction === -1 ? history.length - 1 : null) : current + direction;

        if (next === null || next >= history.length) {
            setRecalledState(null);
            setText('', [], []);

            return true;
        }

        if (next < 0) {
            return true;
        }

        const entry = history[next]!;
        setRecalledState({ index: next, text: entry.text });
        setText(entry.text, entry.mentions);

        return true;
    };

    const leave = (): boolean => {
        if (recalledState === null) {
            return false;
        }

        setRecalledState(null);
        setText('', [], []);

        return true;
    };

    return {
        recalled: (text) => recalledState !== null && text === recalledState.text,
        recall,
        forget: () => setRecalledState(null),
        leave,
        edited: (text) => {
            if (recalledState !== null && text !== recalledState.text) {
                setRecalledState(null);
            }
        }
    };
}
