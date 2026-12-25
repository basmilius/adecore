import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatSendExtras } from '../../../chat-client';
import { useChatHost } from '../../../host/host';
import { useChatScope } from '../../../scope';
import { checkAttachmentLimits, uploadBytes } from '../../attachments';
import { failedSendOutcome, registerComposerSender, sendOutcome, type ChatSendAnswer, type ChatSendOutcome, type ComposerSend } from '../../composer-send';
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
    /* A queued message is open in the box and the machine cannot save it now: Enter says so and leaves it as it is. */
    cannotSave: boolean;
    onSend(text: string, extras: ChatSendExtras): void | Promise<ChatSendAnswer>;
    /* Nobody knows whether Continue arrived. It is offered again, for a person who looked at the conversation first. */
    onContinueUnsure(): void;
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
    cannotSave,
    onSend,
    onContinueUnsure
}: SubmitInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const { draft, setDraft, noteBusy } = box;
    /*
     * The send a person asked for while files were still being read. It is that draft with those files
     * they meant, so it only goes when exactly that comes true: the box still holds the same draft, no
     * import was lost or added, and nothing changed it since, from the editor or from outside it.
     */
    const waiting = useRef<{ how: ComposerSend; picks: boolean; generation: number; version: number; started: number; lost: number } | null>(null);

    /* Sets or calls off the send that waits, and says so where a message that comes back reads it. */
    const wait = (asked: typeof waiting.current): void => {
        waiting.current = asked;
        noteBusy({ sendWaits: asked !== null });
    };

    /* Opens the host's new chat once the host took the message; a host that answers nothing took it. */
    const afterSend = (sent: void | Promise<ChatSendAnswer>, andNew: boolean): void => {
        const openNewChat = host.openNewChat;

        if (!andNew || openNewChat === null) {
            return;
        }

        void Promise.resolve(sent)
            .then((answer) => {
                // Not for a message that may or may not have arrived: a person reads that where it was sent.
                if (sendOutcome(answer) === 'sent') {
                    openNewChat(scope.id, chatId);
                }
            })
            .catch(() => undefined);
    };

    const { returned, generation, generationNow, version } = box;
    const saidFor = useRef(returned);

    // A message the host did not take is back in the box. Said once per message that came back, whatever else drew again since.
    useEffect(() => {
        if (returned !== saidFor.current) {
            saidFor.current = returned;
            setNotice(t('composer.notice.notSent'), 'error');
        }
    }, [returned, setNotice, t]);

    /*
     * Hands a message to the host and empties the box. What was in it is held until the host says it
     * took it, and goes back through the chat's own door when it did not: the answer may come after
     * this composer is gone, and the one on screen then takes it. A message nobody knows the fate of
     * comes back too, as a copy that waits beside the box: it may have arrived, so it is not put back
     * as if it had not, and nothing sends it again.
     */
    const send = (text: string, extras: ChatSendExtras, andNew: boolean): void => {
        const unsentDraft = draft;
        const key = scope.keyOf(chatId);
        const sent = onSend(text, extras);

        const settle = (outcome: ChatSendOutcome): void => {
            if (outcome !== 'sent') {
                returnMessage(key, unsentDraft, outcome === 'refused' ? 'unsent' : 'maybe-sent');
            }
        };

        afterSend(sent, andNew);
        box.clear();

        void Promise.resolve(sent).then(
            (answer) => settle(sendOutcome(answer)),
            (error: unknown) => settle(failedSendOutcome(error))
        );
    };

    const submit = (how: ComposerSend = 'default', picks = true): void => {
        // The box is a queued message then and no draft: nothing of it goes out as a message of its own, and it stays open.
        if (cannotSave) {
            wait(null);
            setNotice(t('composer.notice.queuedNotSavable'));

            return;
        }

        const alternate = how === 'alternate';
        const delivery = steerable && (alternate ? sendDelivery === 'queue' : sendDelivery === 'steer') ? 'steer' : 'queue';
        const { quote, quoteSource } = draft;
        // The one way out: pills leave as the wire's labels, with the pictures they name first.
        const wire = toWire(draft);
        const trimmed = wire.text.trim();

        if (reading > 0) {
            wait({ how, picks, generation: generationNow.current, version, started, lost });

            return;
        }

        wait(null);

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

        // With the menu closed, or passed over with a modifier, only a command typed in full is one.
        const chosen = picks && menus.commandMenuOpen ? menus.commands[menus.activeIndex] : menus.commands.find((command) => command.name === commandQuery);

        if (chosen?.local && controls.runCommand(chosen.name)) {
            box.clear();

            return;
        }

        if (chosen?.skill) {
            menus.chooseSkill(chosen.name);

            return;
        }

        // Whoever sends wants to see what comes back, wherever they were reading.
        scrollTimelineToEnd(chatId, 'instant');

        if (chosen && !chosen.local) {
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

        if (asked.generation !== generationNow.current || asked.version !== version || asked.started !== started || asked.lost !== lost) {
            waiting.current = null;
            noteBusy({ sendWaits: false });
        } else if (reading === 0) {
            waiting.current = null;
            noteBusy({ sendWaits: false });
            submitRef.current(asked.how, asked.picks);
        }
        // `generation` is what brings this back when the box got another draft; the ref says which one it holds now.
    }, [reading, started, lost, version, generation, generationNow, noteBusy]);

    /* A person's own edit after asking to send means another message than the one they asked to send. */
    const cancelWaiting = (): void => wait(null);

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
        const sent = onSend(CONTINUE_PROMPT, {});

        // Continue leaves no draft behind to come back, so what became of it is said here. A refusal puts the button
        // back by itself. Without an answer the turn may be going on already: the person hears that, and nothing sends
        // it a second time for them.
        const settle = (outcome: ChatSendOutcome): void => {
            if (outcome === 'uncertain') {
                setNotice(t('composer.continueUnsure'), 'error');
                onContinueUnsure();
            }
        };

        void Promise.resolve(sent).then(
            (answer) => settle(sendOutcome(answer)),
            (error: unknown) => settle(failedSendOutcome(error))
        );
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

    return { submit, continueTurn, restoreStashed, toggleStash, cancelWaiting };
}
