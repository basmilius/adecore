import type { ChatBackgroundOutputResult } from '@adecore/agent-contracts';
import { messageOf } from '@adecore/ui';
import { useEffect, useState } from 'react';
import { errorCode } from '../transport';
import { useChatActions } from './actions';

export const BACKGROUND_POLL_MS = 1000;

// A refusal that asking again a second later would only repeat.
const FINAL_CODES = new Set(['chat-unsupported', 'task-not-found', 'unknown-request']);

export interface BackgroundOutputState {
    answer: ChatBackgroundOutputResult | null;
    error: string | null;
}

/*
 * Reads a background command's output every second while it runs, and once when it already ended. Each answer replaces
 * the last; a failed read keeps it and says why. Returns the stop.
 */
export function followBackgroundOutput(
    read: () => Promise<ChatBackgroundOutputResult>,
    running: boolean,
    onChange: (change: Partial<BackgroundOutputState>) => void
): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async (): Promise<void> => {
        let again = running;

        try {
            const answer = await read();

            if (stopped) {
                return;
            }

            onChange({ answer, error: null });
            again = running && !answer.ended;
        } catch (error) {
            if (stopped) {
                return;
            }

            onChange({ error: messageOf(error) });
            again = running && !FINAL_CODES.has(errorCode(error) ?? '');
        }

        if (again) {
            timer = setTimeout(() => void poll(), BACKGROUND_POLL_MS);
        }
    };

    void poll();

    return () => {
        stopped = true;

        if (timer !== null) {
            clearTimeout(timer);
        }
    };
}

/* The output of a background command while the component that shows it is drawn; null without a host that reads it. */
export function useBackgroundOutput(chatId: string, taskId: string, running: boolean): BackgroundOutputState | null {
    const read = useChatActions().backgroundOutput;
    const [state, setState] = useState<BackgroundOutputState>({ answer: null, error: null });

    useEffect(() => {
        if (read === undefined) {
            return;
        }

        return followBackgroundOutput(
            () => read(chatId, taskId),
            running,
            (change) => setState((previous) => ({ ...previous, ...change }))
        );
    }, [read, chatId, taskId, running]);

    return read === undefined ? null : state;
}
