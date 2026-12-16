import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatSendExtras } from '../../../chat-client';
import { useChatHost } from '../../../host/host';
import { useChatScope } from '../../../scope';
import { checkAttachmentLimits, uploadBytes } from '../../attachments';
import { registerComposerSender, type ComposerSend } from '../../composer-send';
import { isEmptyDraft, outgoingText } from '../../drafts';
import type { PromptGuard } from '../../guards';
import { toWire } from '../../image-refs';
import { CONTINUE_PROMPT } from '../../logic/continue-after-stop';
import { presentMentions, presentReferences, presentSkills } from '../../mentions';
import { withQuote } from '../../quote';
import { returnMessage } from '../../returned-messages';
import { restorableChats, stashDraft, useStash, type StashedPrompt } from '../../stash';
import { scrollTimelineToEnd } from '../../timeline-scroll';
import type { ComposerInputHandle } from '../ComposerInput';
import type { ChatControls } from './use-chat-controls';
import type { ComposerDraft } from './use-composer-draft';
import type { ComposerMenus } from './use-composer-menus';
import type { NoticeTone } from './use-notice';
import type { PromptHistory } from './use-prompt-history';
import type { ComposerPromptHold } from './use-prompt-hold';

interface SubmitInput {
    chatId: string;
    writable: boolean;
    guard: PromptGuard;
    /* Whether the provider lets a send join a running turn; without it every send queues. */
    steerable: boolean;
    /* Where a running turn takes a send by default; Alt sends the other way. */
    sendDelivery: 'queue' | 'steer';
    draft: ComposerDraft;
    menus: ComposerMenus;
    controls: ChatControls;
    history: PromptHistory;
    hold: ComposerPromptHold;
    inputRef: RefObject<ComposerInputHandle | null>;
    setNotice(notice: string, tone?: NoticeTone): void;
    /* How many files are still being read; a send waits until they are in the draft. */
    reading: number;
    /* How many imports were started and how many never reached the draft; a change in either calls off a send that waited. */
    started: number;
    lost: number;
    onSend(text: string, extras: ChatSendExtras): void | Promise<boolean>;
}

/* Sends the draft, or runs the command it names, and puts it away in the stash and back. */
export function useComposerSubmit({
    chatId,
    writable,
    guard,
    steerable,
    sendDelivery,
    draft: box,
    menus,
    controls,
    history,
    hold,
    inputRef,
    setNotice,
    reading,
    started,
    lost,
    onSend
}: SubmitInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const { draft, setDraft } = box;
    /*
     * The send a person asked for while files were still being read. It is that draft with those files
     * they meant, so it only goes when exactly that comes true: the box still holds the same draft, no
     * import was lost or added, nothing came back into it, and nobody edited it since.
     */
    const waiting = useRef<{ how: ComposerSend; generation: number; started: number; lost: number; returned: number } | null>(null);

    /* Opens the host's new chat once the host took the message; a host that answers nothing took it. */
    const afterSend = (sent: void | Promise<boolean>, andNew: boolean): void => {
        const openNewChat = host.openNewChat;

        if (!andNew || openNewChat === null) {
            return;
        }

        void Promise.resolve(sent)
            .then((taken) => {
                if (taken !== false) {
                    openNewChat(scope.id, chatId);
                }
            })
            .catch(() => undefined);
    };

    const waitingToReturn = box.held[0];

    /*
     * The oldest message that waits beside the box because its files do not fit in it, with what to
     * say about it; null when none does. Putting it back is one step with whatever else comes back,
     * so a refused send never loses a file, and it never goes out again by itself.
     */
    const unsent =
        waitingToReturn === undefined
            ? null
            : {
                  said: waitingToReturn.asked
                      ? t('attachments.image.composer.restoreDoesNotFit', { count: waitingToReturn.count })
                      : t(waitingToReturn.kind === 'unsent' ? 'attachments.image.composer.notSentHeld' : 'attachments.image.composer.heldDoesNotFit'),
                  restore: () => box.giveBack(waitingToReturn.draft, waitingToReturn.kind, true)
              };

    const { returned, generation, generationNow } = box;
    const saidFor = useRef(returned);

    // A message the host did not take is back in the box. Said once per message that came back, whatever else drew again since.
    useEffect(() => {
        if (returned !== saidFor.current) {
            saidFor.current = returned;
            setNotice(t('attachments.image.composer.notSent'), 'error');
        }
    }, [returned, setNotice, t]);

    /*
     * Hands a message to the host and empties the box. What was in it is held until the host says it
     * took it, and goes back through the chat's own door when it did not: the answer may come after
     * this composer is gone, and the one on screen then takes it.
     */
    const send = (text: string, extras: ChatSendExtras, andNew: boolean): void => {
        const unsentDraft = draft;
        const key = scope.keyOf(chatId);
        const sent = onSend(text, extras);

        afterSend(sent, andNew);
        box.clear();

        void Promise.resolve(sent).then(
            (taken) => {
                if (taken === false) {
                    returnMessage(key, unsentDraft);
                }
            },
            () => returnMessage(key, unsentDraft)
        );
    };

    const submit = (how: ComposerSend = 'default'): void => {
        const alternate = how === 'alternate';
        const delivery = steerable && (alternate ? sendDelivery === 'queue' : sendDelivery === 'steer') ? 'steer' : 'queue';
        const { quote, quoteSource } = draft;
        // The one way out: pills leave as the wire's labels, with the pictures they name first.
        const wire = toWire(draft);
        const trimmed = wire.text.trim();

        if (reading > 0) {
            waiting.current = { how, generation: generationNow.current, started, lost, returned };

            return;
        }

        waiting.current = null;

        if (isEmptyDraft(draft) || !writable || guard.tooLong) {
            return;
        }

        // Recheck restored drafts and files that finished reading concurrently.
        const rejected = checkAttachmentLimits(
            0,
            draft.attachments.map((attachment) => ({ ...attachment, bytes: uploadBytes(attachment) }))
        ).rejected[0];

        if (rejected) {
            setNotice(`${rejected.name}: ${rejected.reason}`);

            return;
        }

        hold.release('send');
        const { commandQuery } = menus;
        const chosen = menus.commands[menus.activeIndex];

        if (commandQuery !== null && chosen?.local && controls.runCommand(chosen.name)) {
            box.clear();

            return;
        }

        if (commandQuery !== null && chosen?.skill) {
            menus.chooseSkill(chosen.name);

            return;
        }

        // Whoever sends wants to see what comes back, wherever they were reading.
        scrollTimelineToEnd(chatId, 'instant');

        if (commandQuery !== null && chosen && !chosen.local) {
            send(`/${chosen.name}`, {}, how === 'and-new');

            return;
        }

        const chats = presentReferences(trimmed, draft.chats, menus.referenceChips);
        // A machine without `viewReferences` drops the field, so only the chats it does know reach it.
        const references = menus.referables.chatsOnly ? [] : presentReferences(trimmed, draft.references, menus.referenceChips);

        send(
            outgoingText(draft),
            {
                delivery,
                mentions: presentMentions(trimmed, draft.mentions),
                skills: presentSkills(trimmed, draft.skills),
                chats,
                quoteSource: quote !== '' && quoteSource !== null ? { itemId: quoteSource } : undefined,
                attachments: wire.attachments,
                references: references.length > 0 ? references : undefined
            },
            how === 'and-new'
        );

        menus.close();
        history.forget();
    };

    // A menu row means the draft as it stands when it is picked, so the registration reads the latest submit.
    const submitRef = useRef(submit);

    useEffect(() => {
        submitRef.current = submit;
    });

    useEffect(() => registerComposerSender(scope.keyOf(chatId), (how) => submitRef.current(how)), [scope, chatId]);

    // After the effect above, so the send that waited reads the draft with its files in.
    useEffect(() => {
        const asked = waiting.current;

        if (asked === null) {
            return;
        }

        if (asked.generation !== generationNow.current || asked.started !== started || asked.lost !== lost || asked.returned !== returned) {
            waiting.current = null;
        } else if (reading === 0) {
            waiting.current = null;
            submitRef.current(asked.how);
        }
        // `generation` is what brings this back when the box got another draft; the ref is what says which one it holds now.
    }, [reading, started, lost, returned, generation, generationNow]);

    /* A person's own edit after asking to send means another message than the one they asked to send. */
    const cancelWaiting = (): void => {
        waiting.current = null;
    };

    /*
     * A stashed prompt comes back as text, mentions, skills and the chats this project still has; its
     * files were never kept. Its quote keeps leading to its reply in the chat it came from, and is plain
     * text in any other.
     */
    const restoreStashed = (prompt: StashedPrompt): void => {
        const stashedQuote = prompt.quote;
        const here = stashedQuote !== undefined && stashedQuote.chatId === chatId;

        const { chats, dropped } = restorableChats(
            prompt.chats,
            new Set(menus.referables.items.filter((item) => item.kind === 'chat').map((item) => item.id)),
            chatId
        );

        setDraft((current) => ({
            ...current,
            // Another text altogether: nothing in it names a picture the box holds, whatever it happens to read like.
            imageRefs: [],
            text: stashedQuote === undefined || here ? prompt.text : withQuote(stashedQuote.text, prompt.text),
            mentions: [...prompt.mentions],
            skills: [...prompt.skills],
            chats,
            references: [...prompt.references],
            ...(here ? { quote: stashedQuote.text, quoteSource: stashedQuote.itemId } : {})
        }));

        if (dropped > 0) {
            setNotice(t('composer.notice.stashChatsDropped', { count: dropped }), 'info');
        }

        history.forget();
        inputRef.current?.focus();
    };

    /* Sends the prompt that goes on after a stop through the same door as a typed one, so the host sees a person's message. */
    const continueTurn = (): void => {
        if (!writable) {
            return;
        }

        scrollTimelineToEnd(chatId, 'instant');
        afterSend(onSend(CONTINUE_PROMPT, {}), false);
    };

    /* Cmd+S puts the draft away and clears the box; on an empty box the same key takes the last one back. */
    const toggleStash = (): void => {
        if (isEmptyDraft(draft)) {
            const newest = useStash.getState().prompts[0];

            if (newest) {
                restoreStashed(newest);
            }

            return;
        }

        if (stashDraft(draft, chatId)) {
            box.clear();
            menus.close();
        }
    };

    return { submit, continueTurn, restoreStashed, toggleStash, unsent, cancelWaiting };
}
