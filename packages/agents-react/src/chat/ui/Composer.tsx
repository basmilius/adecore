import type { AgentKind, ChatQueuedMessage, ModelSelection } from '@adecore/agent-contracts';
import { Button, Icon, Kbd, PromptDialog, shortcut, Surface, Tooltip } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import type { EditorState } from '@codemirror/state';
import clsx from 'clsx';
import { ArrowUp, Check, ChevronDown, ListPlus } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatSendExtras } from '../../chat-client';
import type { ChatThreadInfo } from '../../chat-sink';
import { useChatHost } from '../../host/host';
import { useHostCanOrderQueue, useHostComposerStatus, useHostExtraPrompts, useHostSendDelivery } from '../../host/host-hooks';
import { useChatScope } from '../../scope';
import { useProviders } from '../../state/providers';
import { failedSendOutcome, sendOutcome, type ChatSendAnswer } from '../composer-send';
import { isEmptyDraft, outgoingMessage, useUnstoredPart } from '../drafts';
import { PROMPT_MAX_CHARS, promptGuard } from '../guards';
import { draftFiles, type DraftImages, type ImageRef } from '../image-refs';
import { sendDestination, waitingTasks, type SendDestination } from '../logic/send-destination';
import { canSteer } from '../logic/steer';
import { withoutRanges } from '../mentions';
import { useChatPreferences } from '../preferences';
import type { DraftQuote } from '../quote';
import { dismissResumeCompaction } from '../resume-compaction-dismissals';
import { sendShortcut } from '../send-key';
import { scrollTimelineToEnd, subscribeTimelineEnd, timelineAtEnd, timelineReadBack } from '../timeline-scroll';
import { ChatActivity } from './ChatActivity';
import { chipDecorations } from './composer/chips';
import { ComposerBox } from './composer/ComposerBox';
import { ComposerControls } from './composer/ComposerControls';
import { ComposerMenu } from './composer/ComposerMenu';
import { ComposerStatusLine } from './composer/ComposerStatusLine';
import { DraftAttachments } from './composer/DraftParts';
import { imagesOf, type ImagesChange } from './composer/image-field';
import { composerKeyHandler } from './composer/key-handler';
import { useHintedPlaceholder } from './composer/placeholder';
import { QuestionHint } from './composer/QuestionHint';
import { quotesOf } from './composer/quote-field';
import { pointSurface, pressSurface } from './composer/surface';
import { TaskList } from './composer/TaskList';
import { useAltHeld } from './composer/use-alt-held';
import { useChatControls } from './composer/use-chat-controls';
import { useCompactionOffer } from './composer/use-compaction-offer';
import { useComposerDraft } from './composer/use-composer-draft';
import { useComposerMenus } from './composer/use-composer-menus';
import { useComposerSubmit } from './composer/use-composer-submit';
import { useContinuableTurn } from './composer/use-continuable-turn';
import { LEAVE_DROPS_TO_THE_CARD, useDraftFiles } from './composer/use-draft-files';
import { useEffortStepper } from './composer/use-effort-stepper';
import { heldMessageNotice, imagesChangeNotice, UNDO_SHORTCUT, useNotice } from './composer/use-notice';
import { usePendingRequests } from './composer/use-pending-requests';
import { usePointHold } from './composer/use-point-hold';
import { usePromptHistory } from './composer/use-prompt-history';
import { usePromptHold } from './composer/use-prompt-hold';
import { usePromptSuggestion } from './composer/use-prompt-suggestion';
import { useQueueEdit } from './composer/use-queue-edit';
import { useTakeBack } from './composer/use-take-back';
import { ComposerInput, type ComposerInputHandle } from './ComposerInput';
import { GoalDock } from './GoalDock';
import { LimitDock } from './LimitState';
import { PromptComposer } from './PromptComposer';
import { ResumeCompactionDock } from './ResumeCompactionDock';

interface ComposerProps {
    chatId: string;
    info: ChatThreadInfo;
    focused: boolean;
    /*
     * Set where the chat's prompts are answered somewhere else, such as a stack over a canvas: the
     * composer then only points there, and this takes the person to it.
     */
    answerPromptsElsewhere?: () => void;
    disabled: boolean;
    /* Nothing can be written, while the chat's own prompts are still answered here. */
    readOnly?: boolean;
    /* Off where the app shows the chat's workflows somewhere else, such as beside its node. */
    workflowPill?: boolean;
    /*
     * Shows only the input while the focus is somewhere else and there is nothing to act on: no draft, running turn,
     * queue or notice. For a view where the composer is not what a person comes for. With `scrolled` it does so while
     * a person reads back in the thread, also with a draft, until they press or type in it.
     */
    collapsible?: boolean | 'scrolled';
    /* Opened for one CLI from a menu. The model is the remembered one and there is nothing to pick. */
    providerFixed: boolean;
    /*
     * A promise says what became of the message, which a send that also opens a new chat waits for.
     * Nothing, `true` or `sent`: the host took it. `false` or `refused`: it did not arrive, and comes
     * back as the draft. `uncertain`: the request went out and no answer came back, so it waits
     * beside the box and is never sent again by itself. A rejection is read by `failedSendOutcome`:
     * an error with a code a host answers with (or `not-connected`) is `refused`, and one without a
     * code, or with `disconnected`, `timeout` or `bad-reply`, is `uncertain`. A host that catches its
     * own failure returns `failedSendOutcome(e)` from the catch, never `false`, which would put a
     * message back as unsent that may have arrived, and invite a second send.
     */
    onSend(text: string, extras: ChatSendExtras): void | Promise<ChatSendAnswer>;
    /* Another provider's model was picked before the first message; whatever holds the chat has to follow. */
    onRetarget(provider: AgentKind, selection: ModelSelection): Promise<void>;
}

const NO_IMAGE_REFS: readonly ImageRef[] = [];
const NO_QUOTES: readonly DraftQuote[] = [];

/* What the person wrote: the text with spaces where a pill or a question stands. */
function ownText(text: string, state: EditorState): string {
    return withoutRanges(text, [...imagesOf(state).refs, ...quotesOf(state)]);
}

const ALT_ENTER = shortcut('Alt+Enter');

/* The words for where a press sends, with what Option or Alt makes of it where that is something else. */
function sendLabelKey(destination: SendDestination, other: SendDestination, asked: boolean, alternate: boolean): string {
    const hinted = !alternate && other !== destination;

    if (destination === 'list') {
        return hinted ? 'composer.sendTo.listOrAgent' : 'composer.sendTo.list';
    }

    if (destination === 'steer') {
        return hinted ? 'composer.sendTo.steerOrList' : 'composer.sendTo.steer';
    }

    if (asked) {
        return hinted ? 'composer.sendTo.answerOrList' : 'composer.sendTo.answer';
    }

    return hinted ? 'composer.sendTo.agentOrList' : 'composer.sendTo.agent';
}

function ChatComposer({
    chatId,
    info,
    focused,
    answerPromptsElsewhere,
    disabled,
    readOnly = false,
    workflowPill = true,
    collapsible = false,
    providerFixed,
    onSend,
    onRetarget
}: ComposerProps) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const sendDelivery = useHostSendDelivery();
    const sendKey = useChatPreferences((preferences) => preferences.sendKey);
    const provider = useProviders((row) => row.providers.find((entry) => entry.kind === info.provider));
    // Absent until the host answered `provider.list`, so only an explicit false hides anything.
    const capabilities = provider?.capabilities;
    const steerable = canSteer(capabilities);
    const writable = !disabled && !readOnly;
    const ordersQueue = useHostCanOrderQueue(scope.id, chatId);
    const busy = info.activeTurnId !== null;
    const inputRef = useRef<ComposerInputHandle>(null);
    const [dictationToolbar, setDictationToolbar] = useState<HTMLDivElement | null>(null);
    // The picture under the pointer or the focus, by its key: its thumbnail and its pills light up together.
    const [lit, setLit] = useState<string | null>(null);
    const hold = usePromptHold();
    const box = useComposerDraft(chatId, inputRef);
    const { draft } = box;
    const notice = useNotice();
    const history = usePromptHistory(chatId, box);
    const menus = useComposerMenus({ chatId, info, capabilities, providerName: provider?.name, draft: box, inputRef });

    const files = useDraftFiles({
        capabilities,
        providerName: provider?.name,
        writable,
        draft: box,
        inputRef,
        setNotice: notice.setNotice,
        skills: menus.skillNames,
        referables: menus.referables.chatsOnly ? menus.referables.items.filter((item) => item.kind === 'chat') : menus.referables.items,
        referenceChips: menus.referenceChips
    });

    const controls = useChatControls({ chatId, info, notice, onRetarget });

    useEffortStepper({
        chatId,
        info,
        model: provider?.models.find((entry) => entry.slug === info.selection.model),
        writable,
        controls,
        setNotice: notice.setNotice
    });

    // Counted as it leaves: trimmed, and with each pill as the label it is sent as.
    const outgoing = outgoingMessage(draft).text;
    const guard = promptGuard(outgoing);
    const continuable = useContinuableTurn(chatId, info);
    // The stopped turn something went out for, since the chat takes a moment to answer and Continue must not stand there meanwhile.
    const [sentFor, setSentFor] = useState<string | null>(null);
    const extraPrompts = useHostExtraPrompts(scope.id, chatId);
    const statusItems = useHostComposerStatus(scope.id, chatId);

    const { takingBack, takeBack } = useTakeBack({
        chatId,
        draft: box,
        setNotice: notice.setNotice,
        onTaken: () => {
            history.forget();
            inputRef.current?.focus();
        }
    });

    const queueEdit = useQueueEdit({
        chatId,
        draft: box,
        onStarted: () => {
            history.forget();
            inputRef.current?.focus();
        }
    });

    // As it leaves too: a question that opens with a slash is no command.
    const sendInput = { info, text: outgoing, steerable, sendDelivery, ordersQueue };

    const deliver = (alternate: boolean): Pick<ChatSendExtras, 'delivery' | 'listed'> => {
        const destination = sendDestination(sendInput, alternate);

        if (destination === 'list') {
            return { delivery: 'queue', ...(ordersQueue ? { listed: true } : {}) };
        }

        // Where nothing runs a steer goes to the agent ahead of a list that a stop or an error holds.
        const ahead = !busy && (info.queue ?? []).length > 0;
        const prefersSteer = steerable && (sendDelivery === 'steer') !== alternate;

        return { delivery: destination === 'steer' || ahead || prefersSteer ? 'steer' : 'queue' };
    };

    const { submit, continueTurn, restoreStashed, toggleStash, cancelWaiting } = useComposerSubmit({
        chatId,
        writable,
        guard,
        deliver,
        draft: box,
        menus,
        controls,
        history,
        hold,
        inputRef,
        setNotice: notice.setNotice,
        reading: files.reading,
        started: files.started,
        lost: files.lost,
        cannotSave: queueEdit !== null && queueEdit.editingId !== null && !queueEdit.savable,
        onSend: (text, extras) => {
            // Saving an edit writes the queued message anew where it stands, and sends nothing.
            if (queueEdit !== null && queueEdit.editingId !== null) {
                void queueEdit.save(text, extras);

                return;
            }

            setSentFor(continuable);
            const sent = onSend(text, extras);

            // A send the host did not take leaves Continue where it was; the original promise still reaches its caller.
            // One that may have arrived does not: Continue would then go on after a message the turn already has.
            void Promise.resolve(sent).then(
                (answer) => {
                    if (sendOutcome(answer) === 'refused') {
                        setSentFor(null);
                    }
                },
                // The caller has the promise itself and answers its failure; this branch of it only puts Continue back.
                (error: unknown) => {
                    if (failedSendOutcome(error) === 'refused') {
                        setSentFor(null);
                    }
                }
            );

            return sent;
        },
        onContinueUnsure: () => setSentFor(null)
    });

    const editingId = queueEdit?.editingId ?? null;

    /* Edit on a queued message changes it where it stands when the machine can, and takes it back into the draft when not. */
    const editQueued = (message: ChatQueuedMessage): void => {
        if (queueEdit === null) {
            void takeBack(message);
        } else if (queueEdit.savable) {
            void queueEdit.start(message);
        } else {
            // One is open that cannot be saved now. Neither way of editing another would leave it as it is.
            notice.setNotice(t('composer.notice.queuedNotSavable'));
        }
    };
    // The oldest message that came back and waits beside the box, whole, until a person puts it back.
    const waitingBeside = box.held[0];
    const heldLine = waitingBeside === undefined ? null : heldMessageNotice(waitingBeside, editingId !== null, t);

    // A queued message open in the box is no draft: its files are kept by the machine.
    const unstoredPart = useUnstoredPart(chatId);
    const draftUnstored = unstoredPart === 'draft' && box.editing === null && !isEmptyDraft(draft);
    const filesUnstored = unstoredPart === 'files' && box.editing === null && draft.attachments.length > 0;

    const pending = usePendingRequests(chatId);
    const compactionOffer = useCompactionOffer(chatId, info, capabilities?.compaction);
    const sigils = { mentionable: capabilities?.mentions !== false, referable: menus.offersViews, hasSkills: menus.hasSkills };

    const suggestion = usePromptSuggestion({
        chatId,
        info,
        empty: isEmptyDraft(draft),
        writable,
        asked: pending.length > 0,
        fill: (text) => inputRef.current?.insert(text)
    });

    const placeholder = useHintedPlaceholder({ chatId, disabled, readOnly, suggestion: suggestion?.text ?? null, ...sigils });
    const editorExtensions = [
        chipDecorations({
            mentions: draft.mentions,
            skills: menus.pickedSkills,
            references: menus.referenceChips,
            referenceIcon: host.ReferenceIcon,
            named: menus.namedLook,
            hostSkills: menus.hostSkills,
            images: { lit, onLit: setLit }
        }),
        LEAVE_DROPS_TO_THE_CARD
    ];

    /* The timeline owns the scroller; this is the one bit of it the composer needs to know. */
    const atEnd = useSyncExternalStore(
        subscribeTimelineEnd,
        () => timelineAtEnd(chatId),
        () => true
    );

    /* The editor reports its files and pills; a step that took some out says so, with the way back. */
    const onImagesChange = (images: DraftImages, change: ImagesChange): void => {
        box.setImages(images);

        // Anything but the files this very send waits for landing is another message than the one asked to be sent.
        if (!files.landing.current && change.by !== 'outside') {
            cancelWaiting();
        }
        const said = change.by === 'edit' || change.by === 'file' ? imagesChangeNotice(change, t) : null;

        if (said === null) {
            // An undo, a redo or another draft: what a notice offered to take back is no longer what it was.
            notice.dismissAction();

            return;
        }

        notice.setNotice(
            said.text,
            'info',
            said.undoable
                ? {
                      label: t('attachments.undo'),
                      kbd: UNDO_SHORTCUT,
                      // The same undo the key runs, so the button and the key are one step in one history.
                      run: () => {
                          inputRef.current?.undo();
                          inputRef.current?.focus();
                      }
                  }
                : undefined
        );
    };

    const strip = draftFiles(draft.text, draft.imageRefs ?? NO_IMAGE_REFS, draft.attachments);
    const empty = isEmptyDraft(draft);
    const hasTasks = waitingTasks(info).length > 0 || (info.queueStarted ?? []).length > 0;

    const usual = sendDestination(sendInput, false);
    const withAlt = sendDestination(sendInput, true);
    const altHeld = useAltHeld(editingId === null && !empty && usual !== withAlt);
    const destination = altHeld ? withAlt : usual;

    const canContinue = continuable !== null && continuable !== sentFor && empty && writable && pending.length === 0 && extraPrompts.length === 0;
    const byScroll = collapsible === 'scrolled';
    const readBack = useSyncExternalStore(subscribeTimelineEnd, () => timelineReadBack(chatId));
    const inUse =
        (!empty && !byScroll) ||
        busy ||
        canContinue ||
        hasTasks ||
        editingId !== null ||
        heldLine !== null ||
        notice.notice !== null ||
        controls.modelPickerOpen;

    useEffect(() => {
        if (focused) {
            inputRef.current?.focus();
        }
    }, [focused]);

    const points = usePointHold({ draft, generation: box.generation, inputRef, setNotice: notice.setNotice });

    const onKeyDown = composerKeyHandler({
        chatId,
        host,
        sendKey,
        text: draft.text,
        menus,
        history,
        noteKey: files.noteKey,
        suggestion,
        toggleStash,
        submit,
        cancelEdit: () => queueEdit?.cancel() ?? false,
        cancelImport: files.cancelImport,
        holdPoints: points.hold,
        pointsHeld: points.held
    });

    return (
        <div className="chat-composer-content pointer-events-none relative z-10 @container/composer-area w-full">
            {/* Over the composer rather than in the thread, since the composer's height is the one it always clears.
                A read-only composer sits under something that stands in the thread's place, whose end is not this one. */}
            {!atEnd && !readOnly && (
                <div className="absolute inset-x-0 bottom-full mb-2 flex justify-center">
                    <Tooltip label={t('composer.jumpToEnd')} name>
                        <Surface
                            render={<button onClick={() => scrollTimelineToEnd(chatId)} />}
                            className="pointer-events-auto grid h-8 w-8 place-items-center rounded-full text-text-muted hover:text-text"
                        >
                            <Icon icon={ChevronDown} size={16} />
                        </Surface>
                    </Tooltip>
                </div>
            )}
            <ChatActivity chatId={chatId} workflows={workflowPill} />
            {/* Above the status line, whose fade starts under the card's lower edge. */}
            <ComposerBox
                dragging={files.dragging}
                collapsible={collapsible !== false}
                away={byScroll ? readBack : undefined}
                expanded={inUse}
                className="@container/composer pointer-events-auto relative z-1 shadow-float [backdrop-filter:var(--composer-backdrop,blur(14px))]"
                {...files.dropTarget}
            >
                {host.ComposerHeaderSlot && <host.ComposerHeaderSlot scopeId={scope.id} chatId={chatId} disabled={!writable} focused={focused} />}
                <PromptComposer
                    chatId={chatId}
                    pending={pending}
                    focused={focused}
                    onShowElsewhere={answerPromptsElsewhere}
                    disabled={disabled}
                    hasDraft={!empty}
                    denyReason={capabilities?.denyReason === true}
                    onAllAnswered={() => inputRef.current?.focus()}
                    hold={hold}
                >
                    <div
                        className={clsx(writable && 'data-[text-cursor]:cursor-text')}
                        onPointerOver={pointSurface}
                        onMouseDown={(event) => writable && pressSurface(event, inputRef.current)}
                    >
                        <LimitDock chatId={chatId} info={info} />
                        <GoalDock chatId={chatId} info={info} goals={capabilities?.goals} />
                        {compactionOffer && (
                            <ResumeCompactionDock
                                tokens={compactionOffer.tokens}
                                reason={compactionOffer.reason}
                                onCompact={controls.compact}
                                onDismiss={() => dismissResumeCompaction(scope, chatId, compactionOffer.turnId)}
                            />
                        )}
                        <ComposerMenu menus={menus} />
                        {(hasTasks || editingId !== null) && (
                            <TaskList
                                chatId={chatId}
                                info={info}
                                takingBack={takingBack !== null || queueEdit?.starting === true}
                                editingId={editingId}
                                onEdit={editQueued}
                            />
                        )}
                        {strip.length > 0 && (
                            <DraftAttachments files={strip} lit={lit} onLit={setLit} onRemove={box.removeAttachment} onName={files.nameImage} />
                        )}
                        <QuestionHint>
                            <ComposerInput
                                ref={inputRef}
                                dictationToolbar={dictationToolbar}
                                className="composer-input select-text text-sm leading-normal text-text"
                                value={draft.text}
                                images={{ attachments: draft.attachments, refs: draft.imageRefs ?? NO_IMAGE_REFS, quotes: draft.quotes ?? NO_QUOTES }}
                                draftId={box.generation}
                                placeholder={placeholder}
                                disabled={!writable}
                                tabbable={focused || collapsible === true}
                                extensions={editorExtensions}
                                aria={menus.inputAria}
                                onChange={(value, selection, state) => {
                                    hold.noteInput();
                                    // The next edit closes an offer to undo the one before it.
                                    notice.dismissAction();

                                    if (!files.landing.current) {
                                        cancelWaiting();
                                    }

                                    box.edited(value);
                                    menus.setMenuIndex(0);
                                    menus.trackTriggers(ownText(value, state), selection, state);
                                    history.edited(value);
                                }}
                                onImagesChange={onImagesChange}
                                onSelectionChange={(value, selection, state) => menus.trackTriggers(ownText(value, state), selection, state)}
                                onBlur={() => {
                                    menus.close();
                                    hold.release('blur');
                                }}
                                onComposing={hold.setComposing}
                                onKeyDown={onKeyDown}
                                onPaste={files.onPaste}
                                onCopy={files.onCopy}
                            />
                        </QuestionHint>
                        {waitingBeside && heldLine && (
                            <div className="flex items-center gap-2 px-5 pb-1 text-xs text-status-error @max-md/composer:px-3.5" role="alert">
                                <span className="min-w-0">{heldLine.text}</span>
                                {heldLine.restorable && (
                                    <Button size="xs" onClick={() => box.putBack(waitingBeside)}>
                                        {t('composer.restore')}
                                    </Button>
                                )}
                            </div>
                        )}
                        {(draftUnstored || filesUnstored) && (
                            <div className="px-5 pb-1 text-xs text-text-muted @max-md/composer:px-3.5" role="status">
                                <span>
                                    {draftUnstored
                                        ? t('composer.notice.draftUnstored')
                                        : t('composer.notice.filesUnstored', { count: draft.attachments.length })}
                                </span>
                            </div>
                        )}
                        {notice.notice && (
                            <div
                                className={clsx(
                                    'flex items-center gap-2 px-5 pb-1 text-xs @max-md/composer:px-3.5',
                                    notice.tone === 'error' ? 'text-status-error' : 'text-text-muted'
                                )}
                                role={notice.tone === 'error' ? 'alert' : 'status'}
                            >
                                <span className="min-w-0">{notice.notice}</span>
                                {notice.action && (
                                    <Button size="xs" onClick={notice.action.run}>
                                        {notice.action.label}
                                        {notice.action.kbd && <Kbd shortcut={notice.action.kbd} variant="inline" />}
                                    </Button>
                                )}
                            </div>
                        )}
                        {guard.visible && (
                            <div
                                className={clsx(
                                    'px-5 pb-1 text-right text-xs tabular-nums @max-md/composer:px-3.5',
                                    guard.tooLong ? 'text-status-error' : 'text-text-faint'
                                )}
                            >
                                {formatNumber(guard.count)} / {formatNumber(PROMPT_MAX_CHARS)}
                                {guard.tooLong && ` ${t('composer.tooLong')}`}
                            </div>
                        )}
                        <ComposerControls
                            chatId={chatId}
                            info={info}
                            providerFixed={providerFixed}
                            writable={writable}
                            attachable={capabilities?.attachments !== false}
                            emptyDraft={empty}
                            sigils={sigils}
                            controls={controls}
                            send={{
                                visible: !busy || !empty,
                                disabled: empty || !writable || guard.tooLong,
                                icon: editingId !== null ? Check : destination === 'list' ? ListPlus : ArrowUp,
                                label:
                                    editingId === null
                                        ? t(sendLabelKey(destination, altHeld ? usual : withAlt, info.queueAsked !== undefined && !busy, altHeld))
                                        : t('composer.save'),
                                kbd: altHeld ? ALT_ENTER : sendShortcut(sendKey, draft.text.includes('\n')),
                                onSend: (alternate) => submit(alternate ? 'alternate' : 'default'),
                                onContinue: canContinue ? continueTurn : null
                            }}
                            dictationToolbar={setDictationToolbar}
                            onFiles={(picked) => {
                                files.addFiles(picked);
                                inputRef.current?.focus();
                            }}
                            onRestore={restoreStashed}
                            onStash={toggleStash}
                            onSigil={(sigil) => {
                                if (writable) {
                                    inputRef.current?.insertSigil(sigil);
                                }
                            }}
                            insert={(added) => {
                                if (writable) {
                                    inputRef.current?.insert(added);
                                }
                            }}
                        />
                    </div>
                </PromptComposer>
            </ComposerBox>
            <ComposerStatusLine items={statusItems} />
            <PromptDialog
                open={controls.confirmClear}
                title={t('composer.clear.title')}
                description={t('composer.clear.description')}
                confirmLabel={t('composer.clear.confirm')}
                danger
                fallbackMessage={t('composer.notice.clearFailed')}
                onConfirm={controls.forceClearThread}
                onOpenChange={controls.cancelClear}
            />
        </div>
    );
}

/*
 * The composer of one chat. Everything it holds belongs to that chat: the draft, the files still being
 * read into it, a send that waits for them and the undo history. So another chat is another composer,
 * whether or not whoever draws it remembers to give it a key.
 */
export function Composer(props: ComposerProps) {
    const scope = useChatScope();

    return <ChatComposer key={scope.keyOf(props.chatId)} {...props} />;
}
