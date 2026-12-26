import { useRef, useState, type MouseEvent } from 'react';
import { create } from 'zustand';
import { type PromptDraft } from '../../../host/prompts';
import { errorMessage } from '../../../transport';
import { emptyPromptDraft } from './prompts';

/*
 * The answers under way, by prompt id. They outlive the card, so a person can look something up in
 * another view and find what they typed. In memory only: a reload starts a card anew.
 */
const usePromptDrafts = create<Record<string, PromptDraft>>(() => ({}));

interface PromptSessionOptions<T> {
    prompts: readonly T[];
    idOf(prompt: T): string;
    /* Which waiting prompt is in front, given the one that was and where it stood; a new prompt never takes the place of the one being read. */
    pick(waiting: readonly T[], activeId: string | null, activeIndex: number): T | null;
    disabled: boolean;
}

interface PromptSession<T> {
    active: T | null;
    activeId: string | null;
    index: number;
    /* The prompts not answered yet from this card, in the order they came in. */
    waiting: readonly T[];
    setActive(id: string): void;
    draftOf(id: string): PromptDraft;
    setDraft(id: string, draft: PromptDraft): void;
    sending: boolean;
    errorOf(id: string): string | null;
    /* `busy` when another answer is still on its way, so this one was never sent. */
    act(prompt: T, send: () => Promise<void>): Promise<'sent' | 'failed' | 'busy'>;
    onPointerDownCapture(): void;
    onClickCapture(event: MouseEvent): void;
}

/*
 * What answering a row of prompts needs besides the prompts: a draft per request that survives
 * paging and the card leaving the screen, one send at a time, the error of the request that failed,
 * and the requests answered here that the machine has not taken off yet.
 */
export function usePromptSession<T>({ prompts, idOf, pick, disabled }: PromptSessionOptions<T>): PromptSession<T> {
    const [activeId, setActiveId] = useState<string | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const [completed, setCompleted] = useState<string[]>([]);
    const drafts = usePromptDrafts();
    const [sending, setSending] = useState(false);
    // Per prompt, so one that failed while another was in front still says so once a person pages back to it.
    const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
    const busy = useRef(false);
    const pressedRequest = useRef<string | null>(null);
    const stillCompleted = completed.filter((id) => prompts.some((prompt) => idOf(prompt) === id));

    if (stillCompleted.length !== completed.length) {
        setCompleted(stillCompleted);
    }

    const waiting = prompts.filter((prompt) => !completed.includes(idOf(prompt)));
    const active = pick(waiting, activeId, activeIndex);
    const activeKey = active === null ? null : idOf(active);
    const index = active === null ? 0 : waiting.indexOf(active);

    if (index !== activeIndex) {
        setActiveIndex(index);
    }

    if (activeKey !== activeId) {
        setActiveId(activeKey);
    }

    const finish = (id: string) => {
        setCompleted((current) => [...current, id]);

        usePromptDrafts.setState(({ [id]: _sent, ...others }) => others, true);
    };

    const act = async (prompt: T, send: () => Promise<void>): Promise<'sent' | 'failed' | 'busy'> => {
        if (busy.current || disabled) {
            return 'busy';
        }

        const id = idOf(prompt);
        busy.current = true;
        setSending(true);
        setErrors(({ [id]: _previous, ...others }) => others);

        try {
            await send();
            finish(id);

            return 'sent';
        } catch (cause) {
            setErrors((current) => ({ ...current, [id]: errorMessage(cause) }));

            return 'failed';
        } finally {
            busy.current = false;
            setSending(false);
        }
    };

    return {
        active,
        activeId: activeKey,
        index,
        waiting,
        setActive: setActiveId,
        draftOf: (id) => drafts[id] ?? emptyPromptDraft(),
        setDraft: (id, draft) => usePromptDrafts.setState({ [id]: draft }),
        sending,
        errorOf: (id) => errors[id] ?? null,
        act,
        onPointerDownCapture: () => {
            pressedRequest.current = activeKey;
        },
        onClickCapture: (event) => {
            // A press that began on Send cannot become Allow when a request arrives underneath it.
            if (event.detail > 0 && (event.target as HTMLElement).closest('.prompt-card') && pressedRequest.current !== activeKey) {
                event.preventDefault();
                event.stopPropagation();
            }
        }
    };
}
