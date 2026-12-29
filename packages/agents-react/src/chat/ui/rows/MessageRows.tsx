import type {
    ChatApprovalItem,
    ChatAttachment,
    ChatAssistantItem,
    ChatNoteMessage,
    ChatQuestionItem,
    ChatSecretItem,
    ChatThinkingItem,
    ChatToolItem,
    ChatUiChoiceOrigin,
    ChatUserItem,
    ModelSelection
} from '@adecore/agent-contracts';
import { isChatImage, numberedFiles, numberedImages, WAITING_NOTE_PREFIX, type ChatAttachmentKind } from '@adecore/agent-contracts';
import { Button, Icon, IconButton, messageOf, MiddleTruncate, Spinner, Tooltip, useTickingText } from '@adecore/ui';
import { formatAgo, formatClock, formatElapsedShort, formatMoment, formatNumber, formatTokens, useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import {
    ArrowUpRight,
    Bot,
    Brain,
    ChevronDown,
    CircleAlert,
    Clock,
    Cpu,
    Download,
    ExternalLink,
    File,
    FileText,
    FolderDown,
    GitFork,
    Hand,
    Info,
    MessageCircleQuestionMark,
    Minimize2,
    Reply,
    Send,
    Shield,
    SquareTerminal,
    TriangleAlert
} from 'lucide-react';
import { useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { accountLoginOf, accountName, accountsOfKind } from '../../../agents/accounts';
import { CliMark } from '../../../agents/AgentModelLabel';
import { useChatHost, type CommandLookSent, type ReplyAuthor } from '../../../host/host';
import {
    useHostAttachmentUrl,
    useHostChatPlace,
    useHostLoginBlocked,
    useHostReplyAuthor,
    useHostStreaming,
    useHostUnknownItemWords
} from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { useChatRow } from '../../../state/chats';
import { useProviderAccounts } from '../../../state/provider-accounts';
import { useProviders } from '../../../state/providers';
import { useChatActions } from '../../actions';
import { fileBadge, formatBytes } from '../../attachments';
import { messageReferenceTokens, referencedBy } from '../../chat-references';
import { selectionSwitchText } from '../../logic/selection-switch';
import { splitThought, thoughtLine } from '../../logic/thought';
import { threadMenuActions, type ThreadMenuAction } from '../../logic/thread-menu-actions';
import { stripMarkdown } from '../../logic/timeline-copy';
import { toolEntry } from '../../logic/tool-catalog';
import { toolLine, toolStartedAt, toolSummaryIsPath } from '../../logic/tools';
import { presentReferences } from '../../mentions';
import { splitQuote } from '../../quote';
import { useStopTask } from '../../stop-task';
import { jumpToTimelineItem } from '../../timeline-scroll';
import { copySelectionWithChips } from '../chip-clipboard';
import { ATTACHMENT_LIT, ATTACHMENT_NUMBER, ATTACHMENT_TIMES } from '../chips';
import { useOpenForFind } from '../find-reveal';
import { ROW_GUTTER } from '../icons';
import { FileChip, ImageChip } from '../ImageChip';
import { ImageGroup, ImageThumb } from '../ImageView';
import { UiReply } from '../intelligent-ui/UiReply';
import { Markdown, MessageMarkdown, ReplyMarkdown } from '../Markdown';
import { createMarkdownBlockSplitter, settledBlocksText } from '../markdown-blocks';
import { ReferenceLookupContext } from '../reference-lookup';
import { ReferenceChip } from '../ReferenceChip';
import { messagePills } from '../rehype-chips';
import { WHOLE_FADE_CLASS } from '../rehype-fade';
import { ReplyContext, UiReplyNavigationContext } from '../reply-context';
import { useRevealedText } from '../reveal';
import { useReferenceLookup } from '../thread-references';
import { Elapsed } from '../WorkflowAgentLine';
import { Line, LineChevron } from './Line';
import { CARD_FILL, CARD_FRAME, CARD_HEAD, LINE_BODY, LINE_NAME, LINE_SIDE } from './line-look';
import { ToolBody } from './WorkRows';

// A long prompt folds so the answer stays in view; the reader can open it.
const USER_FOLD_LINES = 8;
const USER_FOLD_CHARS = 600;

/* A folded user prompt fades out at the bottom instead of cutting a line in half. */
const FOLD = 'max-h-[10em] overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]';

function useReplyAuthor(chatId: string) {
    const { id } = useChatScope();
    const context = useContext(ReplyContext);
    const author = useHostReplyAuthor(id, context?.chatId ?? chatId);

    return context !== null && context.chatId === undefined ? null : author;
}

/* What the host lets a person do with a file of a message, for the thread's menu. */
function useAttachmentMenu(chatId: string, attachment: ChatAttachment): ThreadMenuAction[] {
    const { t } = useTranslation('agent-chat');
    const { id } = useChatScope();
    const { open, saveToProject } = useChatHost().attachments;
    const menu: ThreadMenuAction[] = [];

    if (open !== undefined) {
        menu.push({
            id: 'image.open',
            group: 'open',
            label: t('generatedImage.open'),
            icon: ExternalLink,
            run: () => open(id, chatId, attachment.id, attachment.name)
        });
    }

    if (saveToProject !== undefined) {
        menu.push({
            id: 'image.save',
            group: 'open',
            label: t('generatedImage.save'),
            icon: FolderDown,
            // The host's dialog shows why a save failed.
            run: () => void saveToProject(id, chatId, attachment.id, attachment.name).catch(() => undefined)
        });
    }

    return menu;
}

/*
 * A file attached to a message that is not a picture. `download` is what saves a blob URL: the shell
 * hands a link that opens a window to the system browser, which cannot reach a blob of this page.
 */
function useAttachmentLink(chatId: string, attachment: ChatAttachment) {
    const { t } = useTranslation('agent-chat');
    const { id } = useChatScope();
    const { url } = useHostAttachmentUrl(id, chatId, attachment.id);
    const badge = fileBadge(attachment.name);
    const link = useRef<HTMLAnchorElement>(null);
    const menu = useAttachmentMenu(chatId, attachment);

    const download: ThreadMenuAction = {
        id: 'attachment.download',
        group: 'open',
        label: t('timeline.menu.download'),
        icon: Download,
        disabled: url === null,
        run: () => link.current?.click()
    };

    const card = (
        // The link's own padding is part of it, so the menu's actions hang on a box around it that draws nothing.
        <span ref={threadMenuActions([...menu, download])} className="contents">
            <Tooltip label={attachment.name}>
                <a
                    ref={link}
                    href={url ?? undefined}
                    download={attachment.name}
                    target="_blank"
                    rel="noreferrer"
                    aria-disabled={url === null}
                    className="flex h-28 w-36 flex-col rounded-xl border border-border bg-surface-raised bg-clip-padding p-2.5 text-left hover:bg-surface-hover-edged"
                >
                    <span className="flex h-6 min-w-6 items-center justify-center self-start rounded-md border border-border px-1.5 text-xs font-medium text-text-muted">
                        {badge ?? <Icon icon={File} size={12} />}
                    </span>
                    <span className="mt-auto line-clamp-2 text-xs break-all text-text">{attachment.name}</span>
                    <span className="text-xs text-text-faint">{formatBytes(attachment.size)}</span>
                </a>
            </Tooltip>
        </span>
    );

    return { card, url, link };
}

function AttachmentLink({ chatId, attachment }: { chatId: string; attachment: ChatAttachment }) {
    return useAttachmentLink(chatId, attachment).card;
}

function useAttachmentThumb(chatId: string, attachment: ChatAttachment) {
    const { id } = useChatScope();
    const source = useHostAttachmentUrl(id, chatId, attachment.id);
    const menu = useAttachmentMenu(chatId, attachment);
    const thumb = <ImageThumb source={source} alt={attachment.name} className="max-h-32 max-w-48 object-cover" menu={menu} />;

    return { thumb, url: source.url };
}

function AttachmentThumb({ chatId, attachment }: { chatId: string; attachment: ChatAttachment }) {
    return useAttachmentThumb(chatId, attachment).thumb;
}

interface UserRowProps {
    chatId: string;
    item: ChatUserItem;
    /* The agent does not have the message yet, so its bubble is an outline. */
    pending?: boolean;
}

/* An attachment the text of a message names, with the number its label has and how often the text names it. */
interface Named {
    attachment: ChatAttachment;
    kind: ChatAttachmentKind;
    n: number;
    count: number;
}

/* What the card of a named attachment hands its pills: its address, and what a click on the card does, null while it has none. */
interface NamedLink {
    url: string | null;
    open: (() => void) | null;
}

const NO_LINK: NamedLink = { url: null, open: null };

/* The attachment of a message the pointer is on and the one the focus is on, by id: its card or one of its pills. */
interface Lit {
    hovered: string | null;
    focused: string | null;
}

const NOTHING_LIT: Lit = { hovered: null, focused: null };

/* The handlers that say the pointer or the focus came to the attachment `id`, or left it. */
function highlightOf(id: string, setLit: Dispatch<SetStateAction<Lit>>) {
    return {
        onMouseEnter: () => setLit((lit) => ({ ...lit, hovered: id })),
        onMouseLeave: () => setLit((lit) => (lit.hovered === id ? { ...lit, hovered: null } : lit)),
        onFocus: () => setLit((lit) => ({ ...lit, focused: id })),
        onBlur: () => setLit((lit) => (lit.focused === id ? { ...lit, focused: null } : lit))
    };
}

interface NamedCardProps {
    chatId: string;
    named: Named;
    lit: boolean;
    highlight: ReturnType<typeof highlightOf>;
    onLink(id: string, link: NamedLink): void;
}

/*
 * The thumbnail of a picture the text names, under its number. It holds the attachment's one host
 * subscription and hands its address to the pills, so a URL that arrives late reaches all of them.
 */
function NamedPicture({ chatId, named, lit, highlight, onLink }: NamedCardProps) {
    const { t } = useTranslation('agent-chat');
    const { attachment, n, count } = named;
    const { thumb, url } = useAttachmentThumb(chatId, attachment);
    const strip = useRef<HTMLDivElement>(null);

    useEffect(() => {
        // The group's own button, so the arrows walk the strip once, even for repeated pills.
        onLink(attachment.id, { url, open: url === null ? null : () => strip.current?.querySelector('button')?.click() });
    }, [attachment.id, url, onLink]);

    return (
        <div
            ref={strip}
            {...highlight}
            data-image-number={n}
            data-lit={lit ? '' : undefined}
            className={clsx('relative self-start rounded-lg', lit && ATTACHMENT_LIT)}
        >
            {thumb}
            <span className={clsx(ATTACHMENT_NUMBER, 'pointer-events-none absolute bottom-1 left-1 bg-surface-raised/90 text-text select-none')}>
                {formatNumber(n)}
            </span>
            {count > 1 && (
                <span className={clsx(ATTACHMENT_TIMES, 'pointer-events-none absolute right-1 bottom-1 bg-accent text-accent-text select-none')}>
                    {t('attachments.times', { count, times: formatNumber(count) })}
                </span>
            )}
        </div>
    );
}

/* The card of a file the text names that is no picture, under its number. Its pills open what a click on the card opens. */
function NamedFile({ chatId, named, lit, highlight, onLink }: NamedCardProps) {
    const { t } = useTranslation('agent-chat');
    const { attachment, n, count } = named;
    const { card, url, link } = useAttachmentLink(chatId, attachment);

    useEffect(() => {
        onLink(attachment.id, { url, open: url === null ? null : () => link.current?.click() });
    }, [attachment.id, url, link, onLink]);

    return (
        <div {...highlight} data-file-number={n} data-lit={lit ? '' : undefined} className={clsx('relative self-start rounded-xl', lit && ATTACHMENT_LIT)}>
            {card}
            <span className="pointer-events-none absolute top-2.5 right-2.5 flex h-6 items-center gap-1 select-none">
                {count > 1 && (
                    <span className={clsx(ATTACHMENT_TIMES, 'bg-accent text-accent-text')}>
                        {t('attachments.times', { count, times: formatNumber(count) })}
                    </span>
                )}
                <span className={clsx(ATTACHMENT_NUMBER, 'bg-text/8 text-text')}>{formatNumber(n)}</span>
            </span>
        </div>
    );
}

/*
 * A kind is numbered once the text names one of it: every picture then, or every other file, so a
 * label finds its attachment by its place in the list. A message that names nothing gets plain cards without numbers.
 */
function namedAttachments(item: ChatUserItem): Named[] {
    const attachments = item.attachments ?? [];
    const images = numberedImages(attachments);
    const files = numberedFiles(attachments);
    const pills = messagePills(item.text, { images: images.length, files: files.length });

    return (['image', 'file'] as const).flatMap((kind): Named[] => {
        const labels = pills.filter((pill) => pill.kind === kind);

        return labels.length === 0
            ? []
            : (kind === 'image' ? images : files).map((attachment, index) => ({
                  attachment,
                  kind,
                  n: index + 1,
                  count: labels.filter(({ n }) => n === index + 1).length
              }));
    });
}

export function UserRow({ chatId, item, pending = false }: UserRowProps) {
    const { t } = useTranslation('agent-chat');
    const [open, setOpen] = useState(false);
    const long = item.text.split('\n').length > USER_FOLD_LINES || item.text.length > USER_FOLD_CHARS;
    const attachments = item.attachments ?? [];
    const named = namedAttachments(item);
    const [lit, setLit] = useState(NOTHING_LIT);
    const [links, setLinks] = useState<Record<string, NamedLink>>({});
    const onLink = (id: string, link: NamedLink) => setLinks((known) => ({ ...known, [id]: link }));
    const isLit = (id: string): boolean => lit.hovered === id || lit.focused === id;

    const pillOf = ({ attachment, kind, n }: Named) => {
        const { url, open: openFile } = links[attachment.id] ?? NO_LINK;
        const shared = { ...highlightOf(attachment.id, setLit), n, name: attachment.name, place: 'message' as const, lit: isLit(attachment.id) };

        return {
            id: attachment.id,
            pill:
                kind === 'image' ? <ImageChip {...shared} url={url} onOpen={openFile ?? undefined} /> : <FileChip {...shared} onOpen={openFile ?? undefined} />
        };
    };

    // Undefined for a kind the text names none of, which the text is then not searched for.
    const pictures = named.some((entry) => entry.kind === 'image') ? named.filter((entry) => entry.kind === 'image').map(pillOf) : undefined;
    const files = named.some((entry) => entry.kind === 'file') ? named.filter((entry) => entry.kind === 'file').map(pillOf) : undefined;
    const [missing, setMissing] = useState(false);
    const { keyOf } = useChatScope();
    const lookup = useReferenceLookup(chatId);
    const referenced = [...(item.chats ?? []), ...(item.references ?? [])];
    const references = messageReferenceTokens(item, lookup.items);
    // A chat attached before `#` existed, or a view renamed since a message that kept no names, is not in the text; it stands beside it.
    const placed = presentReferences(item.text, referenced, references);
    const beside = referenced.filter((id) => !placed.includes(id));
    useOpenForFind(item.id, 'text', setOpen);
    // A quote only leads somewhere when the message still opens with the blockquote it was sent with.
    const quoted = item.quoteSource === undefined ? null : splitQuote(item.text);
    const source = item.quoteSource?.itemId;

    function goToSource(): void {
        if (source !== undefined) {
            setMissing(false);
            jumpToTimelineItem(keyOf(chatId), source, { flash: true, onMissing: () => setMissing(true) });
        }
    }

    return (
        <ReferenceLookupContext value={lookup}>
            <div data-find-item={item.id} className="flex flex-col items-end" onCopy={(e) => copySelectionWithChips(e.nativeEvent)}>
                <MessageHeading>{t('rows.user.heading')}</MessageHeading>
                {attachments.length > 0 && (
                    <div className="mb-1.5 flex max-w-[80%] flex-wrap justify-end gap-1.5">
                        <ImageGroup>
                            {attachments.map((attachment) => {
                                const entry = named.find((candidate) => candidate.attachment.id === attachment.id);
                                const card = { chatId, lit: isLit(attachment.id), highlight: highlightOf(attachment.id, setLit), onLink };

                                if (entry !== undefined) {
                                    return entry.kind === 'image' ? (
                                        <NamedPicture key={attachment.id} named={entry} {...card} />
                                    ) : (
                                        <NamedFile key={attachment.id} named={entry} {...card} />
                                    );
                                }

                                return isChatImage(attachment) ? (
                                    <AttachmentThumb key={attachment.id} chatId={chatId} attachment={attachment} />
                                ) : (
                                    <AttachmentLink key={attachment.id} chatId={chatId} attachment={attachment} />
                                );
                            })}
                        </ImageGroup>
                    </div>
                )}
                {beside.length > 0 && (
                    <div className="mb-1.5 flex max-w-[80%] flex-wrap justify-end gap-1.5">
                        {beside.map((id) => (
                            <ReferenceChip key={id} id={id} />
                        ))}
                    </div>
                )}
                {item.uiChoice !== undefined && <ChoiceLine chatId={chatId} choice={item.uiChoice} />}
                {item.text !== '' && (
                    <div
                        className={clsx(
                            'relative max-w-[80%] rounded-2xl text-sm wrap-anywhere text-text select-text',
                            // The border takes a pixel of the padding, so the words stay where they are once the bubble fills.
                            pending ? 'border border-dashed border-text-muted px-3.25 py-2.25' : 'bg-surface-active px-3.5 py-2.5'
                        )}
                    >
                        <div data-find-field="text" className={clsx(long && !open && FOLD)}>
                            {quoted !== null && source !== undefined ? (
                                <>
                                    {/* A div, since the quote is block markdown and a button holds none. */}
                                    <Tooltip label={t('composer.quote.goToSource')}>
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            className="mb-2 cursor-pointer rounded-sm border-l-2 border-border-strong pl-2.5 text-text-muted hover:bg-text/5 hover:text-text focus-visible:outline-2 focus-visible:outline-accent-on-surface"
                                            onClick={goToSource}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    goToSource();
                                                }
                                            }}
                                        >
                                            <MessageMarkdown text={quoted.quote} />
                                        </div>
                                    </Tooltip>
                                    {missing && <div className="mb-2 text-xs text-text-faint">{t('rows.user.quoteGone')}</div>}
                                    {quoted.rest !== '' && (
                                        <MessageMarkdown
                                            text={quoted.rest}
                                            mentions={item.mentions}
                                            skills={item.skills}
                                            references={references}
                                            pictures={pictures}
                                            files={files}
                                        />
                                    )}
                                </>
                            ) : (
                                <MessageMarkdown
                                    text={item.text}
                                    mentions={item.mentions}
                                    skills={item.skills}
                                    references={references}
                                    pictures={pictures}
                                    files={files}
                                />
                            )}
                        </div>
                        {long && (
                            <button className="mt-1 flex items-center gap-1 text-xs text-text-muted hover:text-text" onClick={() => setOpen((o) => !o)}>
                                <Icon icon={ChevronDown} size={12} className={clsx('transition-transform', open && 'rotate-180')} />{' '}
                                {open ? t('rows.user.showLess') : t('rows.user.showAll')}
                            </button>
                        )}
                    </div>
                )}
            </div>
        </ReferenceLookupContext>
    );
}

/* A message another node sent the chat, as a filled card of one line that opens to the whole of it. */
export function SentMessageRow({ chatId, id, message, at }: { chatId: string; id: string; message: ChatNoteMessage; at?: number | undefined }) {
    const { t } = useTranslation('agent-chat');
    const lookup = useReferenceLookup(chatId);
    const { id: scopeId } = useChatScope();
    const { outsideReference } = useChatHost();
    // Under the name the node has now, as a reference to it is.
    const name = (lookup.items.find((entry) => entry.id === message.from)?.name ?? message.title) || t('rows.message.unnamed');
    const waiting = message.state === 'waiting';
    const limited = waiting && message.limited === true;
    let side: ReactNode;

    if (waiting) {
        side = <span className="shrink-0 text-status-needs-you">{t('rows.message.waits')}</span>;
    } else if (message.state === 'dropped') {
        side = <span className={LINE_SIDE}>{t('rows.message.expired')}</span>;
    }

    return (
        <ReferenceLookupContext value={lookup}>
            <MessageCard
                id={id}
                heading={t('rows.message.heading', { name })}
                icon={<Icon icon={outsideReference?.(scopeId, message.from)?.icon ?? Bot} size={12} />}
                name={name}
                text={message.text}
                side={side}
                at={at}
                startsOpen={limited}
                foot={
                    <>
                        {limited ? (
                            <LimitedMessageState chatId={chatId} />
                        ) : (
                            message.state !== undefined && <div className="text-xs text-text-muted">{t(`rows.message.${message.state}`)}</div>
                        )}
                        <span className="flex">
                            <ReferenceChip id={message.from} lastName={message.title} />
                        </span>
                    </>
                }
            />
        </ReferenceLookupContext>
    );
}

/*
 * A message that waits because messages opened all the turns they may in this chat this hour. A person
 * hands it over with a prompt of their own, whose turn takes every waiting message in its preamble.
 */
function LimitedMessageState({ chatId }: { chatId: string }) {
    const { t } = useTranslation('agent-chat');
    const { send } = useChatActions();
    const host = useChatHost();
    const [sending, setSending] = useState(false);

    const deliver = (): void => {
        if (send === undefined) {
            return;
        }

        setSending(true);
        send(chatId, t('rows.message.deliverPrompt'))
            .catch((error: unknown) => {
                host.notify({
                    kind: 'error',
                    title: t('rows.message.deliverFailed'),
                    description: messageOf(error, t('subagents.noAnswer'))
                });
            })
            .finally(() => setSending(false));
    };

    return (
        <div className="flex flex-col items-start gap-1.5 text-xs text-text-muted">
            <span>{t('rows.message.limited')}</span>
            {send !== undefined && (
                <Button size="xs" variant="secondary" disabled={sending} onClick={deliver}>
                    {t('rows.message.deliverNow')}
                </Button>
            )}
        </div>
    );
}

/* How a message to another node went, at the end of its card; one that arrived has nothing to say. */
function SentState({ tool, state }: { tool: ChatToolItem; state: CommandLookSent['state'] }) {
    const { t } = useTranslation('agent-chat');

    switch (state) {
        case 'sending':
            return <Elapsed startedAt={toolStartedAt(tool)} />;
        case 'waiting':
            return <span className={LINE_SIDE}>{t('rows.sent.waiting')}</span>;
        case 'failed':
            return tool.stopped === true ? (
                <span className={LINE_SIDE}>{t('work.interrupted')}</span>
            ) : (
                <span className="shrink-0 text-status-error">{t('rows.sent.failed')}</span>
            );
        default:
            return null;
    }
}

/*
 * A message this chat's agent sent another node: said by the agent, so the card has a frame where one said to it is
 * filled. Opened, it leads to where it went and to the call that sent it.
 */
export function SentByAgentRow({ chatId, id, tool, sent }: { chatId: string; id: string; tool: ChatToolItem; sent: CommandLookSent }) {
    const { t } = useTranslation('agent-chat');
    const lookup = useReferenceLookup(chatId);
    const [showsCall, setShowsCall] = useState(false);
    const name = (lookup.items.find((entry) => entry.id === sent.to)?.name ?? sent.title) || t('rows.message.unnamed');

    return (
        <ReferenceLookupContext value={lookup}>
            <MessageCard
                id={id}
                heading={t('rows.sent.heading', { name })}
                icon={sent.state === 'sending' ? <Spinner size={12} className="text-status-running" /> : <Icon icon={Send} size={12} />}
                name={t('rows.sent.to', { name })}
                text={sent.text}
                side={sent.state === 'delivered' ? undefined : <SentState tool={tool} state={sent.state} />}
                at={tool.createdAt}
                framed
                foot={
                    <>
                        {sent.reason !== undefined && <div className="text-xs text-text-muted">{sent.reason}</div>}
                        <span className="flex items-center gap-1.5">
                            <ReferenceChip id={sent.to} lastName={sent.title ?? ''} goneHint={sent.hint ?? sent.to} />
                            <IconButton
                                icon={SquareTerminal}
                                size="sm"
                                label={t(showsCall ? 'rows.sent.hideCall' : 'rows.sent.showCall')}
                                onClick={() => setShowsCall((was) => !was)}
                            />
                        </span>
                        {showsCall && (
                            <div className="-ml-6">
                                <ToolBody tool={tool} chatId={chatId} />
                            </div>
                        )}
                    </>
                }
            />
        </ReferenceLookupContext>
    );
}

/* What the host told the agent in front of a prompt, said under the host's own name, which the text no longer has to lead with. */
function HostSaidRow({ id, text, author, at }: { id: string; text: string; author: ReplyAuthor; at: number | undefined }) {
    const { t } = useTranslation('agent-chat');
    const prefix = `${author.name}: `;
    const words = text
        .split('\n\n')
        .map((part) => (part.startsWith(prefix) ? part.slice(prefix.length) : part))
        .join('\n\n');

    return <MessageCard id={id} heading={t('rows.message.heading', { name: author.name })} icon={author.mark} name={author.name} text={words} at={at} />;
}

interface MessageCardProps {
    id: string;
    heading: string;
    icon: ReactNode;
    name: string;
    text: string;
    /* How the message stands, in the place of its time. */
    side?: ReactNode;
    at?: number | undefined;
    /* A frame instead of a filled ground, for what the agent said itself. */
    framed?: boolean;
    startsOpen?: boolean;
    /* Under the words of an opened message. */
    foot?: ReactNode;
}

/* A message the person did not write: who said it and how it starts on one line, and the whole of it behind that. */
function MessageCard({ id, heading, icon, name, text, side, at, framed = false, startsOpen = false, foot }: MessageCardProps) {
    const [open, setOpen] = useState(startsOpen);
    useOpenForFind(id, 'text', setOpen);
    useFormatLocale();

    return (
        <div data-find-item={id} className={framed ? CARD_FRAME : CARD_FILL}>
            <MessageHeading>{heading}</MessageHeading>
            <button type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
                <span className={clsx(ROW_GUTTER, 'text-text')}>{icon}</span>
                <span className="flex min-w-0 grow items-baseline gap-2">
                    <span className={LINE_NAME}>{name}</span>
                    {!open && <span className="min-w-0 truncate">{stripMarkdown(text).replace(/\s+/g, ' ').trim()}</span>}
                </span>
                {side ??
                    (at !== undefined && (
                        <time dateTime={new Date(at).toISOString()} className={LINE_SIDE}>
                            {formatClock(at)}
                        </time>
                    ))}
                <LineChevron open={open} />
            </button>
            {open && (
                <div className="flex flex-col gap-2 pr-3 pb-2.5 pl-9 text-sm wrap-anywhere text-text select-text">
                    <div data-find-field="text">
                        <MessageMarkdown text={text} />
                    </div>
                    {foot}
                </div>
            )}
        </div>
    );
}

/*
 * The choice a message answers. The label stays out of the message, which holds exactly what the agent
 * read, and out of a copied selection; a screen reader hears it between the heading and the message.
 */
function ChoiceLine({ chatId, choice }: { chatId: string; choice: ChatUiChoiceOrigin }) {
    const { t } = useTranslation('agent-chat');
    const inherited = useContext(UiReplyNavigationContext);
    const navigation = inherited?.chatId === chatId ? inherited : null;
    const Tag = navigation ? 'button' : 'div';

    return (
        <Tag
            type={navigation ? 'button' : undefined}
            onClick={navigation ? () => navigation.reveal(choice) : undefined}
            className={clsx(
                'mb-1 flex max-w-[80%] items-start gap-1.5 px-1 text-left text-xs text-text-muted select-none',
                navigation && 'rounded-md hover:text-text focus-visible:outline-2 focus-visible:outline-accent-on-surface'
            )}
        >
            <Icon icon={Reply} size={12} className="mt-1 shrink-0" />
            <span className="min-w-0 wrap-anywhere">
                {choice.older
                    ? t('blocks.choseOlder', { label: choice.label, time: formatMoment(choice.sourceAt) })
                    : t('blocks.chose', { label: choice.label })}
            </span>
        </Tag>
    );
}

/*
 * Who wrote a message, for a screen reader only: one heading per message is what lets VoiceOver's
 * rotor walk a thread from message to message. `select-none`, so a selection copied across two
 * messages does not pick the names up.
 */
function MessageHeading({ children }: { children: ReactNode }) {
    return <h3 className="sr-only select-none">{children}</h3>;
}

/* The report a subagent handed back: the result of its conversation, so a card that stands open. */
export function ReportRow({ id, text }: { id: string; text: string }) {
    const { t } = useTranslation('agent-chat');
    const [open, setOpen] = useState(true);
    useOpenForFind(id, 'text', setOpen);

    return (
        <div data-find-item={id} className={CARD_FRAME}>
            <MessageHeading>{t('rows.report.heading')}</MessageHeading>
            <button type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={open} onClick={() => setOpen((was) => !was)}>
                <span className={ROW_GUTTER}>
                    <Icon icon={FileText} size={12} />
                </span>
                <span className="min-w-0 grow truncate font-medium text-text">{t('rows.report.heading')}</span>
                <LineChevron open={open} />
            </button>
            {open && (
                <div data-find-field="text" data-quote-answer className="pr-3 pb-2.5 pl-9">
                    <ReplyMarkdown text={text} streaming={false} />
                </div>
            )}
        </div>
    );
}

/* The heading of a reply, named after its author when the host names one and after the agent the chat runs otherwise. */
function ReplyHeading({ chatId }: { chatId: string }) {
    const { t } = useTranslation('agent-chat');
    const context = useContext(ReplyContext);
    const author = useReplyAuthor(chatId);
    const kind = useChatRow(chatId, (row) => row?.info.provider);
    const name = useProviders((s) => s.providers.find((provider) => provider.kind === (context?.provider ?? kind))?.name);

    return <MessageHeading>{author?.name ?? name ?? t('rows.reply.agent')}</MessageHeading>;
}

/*
 * The line over a reply with who wrote it and how long ago, when the host names its author. A screen
 * reader hears the name from the reply's own heading, so this line is for the eye only.
 */
export function ReplyHeader({ chatId, at }: { chatId: string; at: number | null }) {
    const author = useReplyAuthor(chatId);

    if (author === null) {
        return null;
    }

    return (
        <div aria-hidden className="mb-1 flex h-6 items-center gap-2 text-sm font-medium text-text select-none">
            {author.mark}
            <span className="min-w-0 truncate">{author.name}</span>
            {at !== null && <ReplyAge at={at} />}
        </div>
    );
}

function ReplyAge({ at }: { at: number }) {
    const ref = useTickingText(() => formatAgo(Date.now() - at), 30_000);

    return <span ref={ref} className="shrink-0 font-normal text-text-faint" />;
}

type StreamingMode = ReturnType<typeof useHostStreaming>;

function useAssistantItem(chatId: string, derived: ChatAssistantItem, mode: StreamingMode): ChatAssistantItem {
    return useChatRow(chatId, (row) => {
        const current = row?.items[derived.id];

        if (current?.kind !== 'assistant') {
            return derived;
        }

        if (!current.streaming || mode === 'blocks') {
            return current;
        }

        if (mode === 'words' && current.ui?.length && !current.parentToolUseId) {
            return current;
        }

        const structural = row?.structure[derived.id];

        if (structural?.kind === 'assistant' && structural.streaming && (mode === 'whole' || (structural.text === '') === (current.text === ''))) {
            return structural;
        }

        return current;
    });
}

/* The thought as the thread holds it; while it is written its words come through `useThinkingLine`, so a delta draws no row. */
function useThinkingItem(chatId: string, derived: ChatThinkingItem): ChatThinkingItem {
    return useChatRow(chatId, (row) => {
        const current = row?.items[derived.id];

        if (current?.kind !== 'thinking') {
            return derived;
        }

        const structural = row?.structure[derived.id];

        return current.streaming && structural?.kind === 'thinking' && structural.streaming ? structural : current;
    });
}

/* What the thought under way is about now, in a line; empty while there is none, or where the host shows a text only whole. */
function useThinkingLine(chatId: string, derived: ChatThinkingItem): string {
    const mode = useHostStreaming();

    return useChatRow(chatId, (row) => {
        const current = row?.items[derived.id] ?? derived;

        return mode !== 'whole' && current.kind === 'thinking' && current.streaming ? thoughtLine(current.text) : '';
    });
}

/*
 * A reply, streamed a word, a block or the whole of it at a time. Only a row that saw the reply being
 * written fades anything in: an old reply scrolled back into view just stands there.
 */
export function AssistantRow({ chatId, item: derived }: { chatId: string; item: ChatAssistantItem }) {
    const mode = useHostStreaming();
    const item = useAssistantItem(chatId, derived, mode);
    const threadLookup = useReferenceLookup(chatId);
    const lookup = { ...threadLookup, referenced: referencedBy(threadLookup.referenced ?? [], derived.createdAt) };
    const scope = useChatScope();
    const context = useContext(ReplyContext);
    const reply = context === null && !item.parentToolUseId ? { scopeId: scope.id, chatId, itemId: item.id, streaming: item.streaming } : undefined;
    const [sawWriting] = useState(item.streaming);
    const [split] = useState(createMarkdownBlockSplitter);
    const live = mode === 'words' && item.streaming;
    const reveal = useRevealedText(item.text, live, scope.keyOf(chatId), item.id);

    if (item.ui?.length && !item.parentToolUseId && !(mode === 'whole' && item.streaming)) {
        return (
            <div data-find-item={item.id} className="-mx-1 px-1 pb-2" onCopy={(e) => copySelectionWithChips(e.nativeEvent)}>
                <ReplyHeading chatId={chatId} />
                <div data-find-field="text" data-quote-answer className="contents">
                    <ReferenceLookupContext value={lookup}>
                        <UiReply
                            text={item.text}
                            blocks={item.ui}
                            answers={item.uiAnswers}
                            queries={item.uiQueries}
                            reply={reply}
                            context={{ scopeId: scope.id, chatId, itemId: item.id, phase: item.streaming ? 'streaming' : 'final' }}
                        />
                    </ReferenceLookupContext>
                </div>
            </div>
        );
    }

    if (mode === 'blocks') {
        const settled = item.streaming ? settledBlocksText(item.text, split) : item.text;

        return (
            <div data-find-item={item.id} className="-mx-1 px-1 pb-2" onCopy={(e) => copySelectionWithChips(e.nativeEvent)}>
                <ReplyHeading chatId={chatId} />
                {settled !== '' && (
                    <div data-find-field="text" data-quote-answer className="contents">
                        <ReferenceLookupContext value={lookup}>
                            <ReplyMarkdown text={settled} streaming={false} arriving={sawWriting} reply={reply} />
                        </ReferenceLookupContext>
                    </div>
                )}
            </div>
        );
    }

    // The header of the turn says it is at work, so nothing stands in for words that are still to come.
    if (mode === 'whole' && item.streaming) {
        return <ReplyHeading chatId={chatId} />;
    }

    return (
        <div
            data-find-item={item.id}
            className={clsx('-mx-1 px-1 pb-2', mode === 'whole' && sawWriting && WHOLE_FADE_CLASS)}
            onCopy={(e) => copySelectionWithChips(e.nativeEvent)}
        >
            <ReplyHeading chatId={chatId} />
            <div data-find-field="text" data-quote-answer className="contents">
                <ReferenceLookupContext value={lookup}>
                    <ReplyMarkdown text={reveal.text} streaming={reveal.active} reply={reply} />
                </ReferenceLookupContext>
            </div>
            {live && item.text === '' && <span className="inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-text-faint align-middle" />}
        </div>
    );
}

/*
 * What the model thought before it answered, folded away once the answer starts, because the thought is
 * worth a glance and rarely worth reading twice: its line is the heading or the first sentence it opens
 * with, and opening that adds the rest as Markdown.
 */
export function ThinkingRow({ chatId, item: derived }: { chatId: string; item: ChatThinkingItem }) {
    const { t } = useTranslation('agent-chat');
    const [open, setOpen] = useState(false);
    const item = useThinkingItem(chatId, derived);
    const live = useThinkingLine(chatId, derived);
    const { title, body } = splitThought(item.streaming ? '' : item.text);
    const duration = formatElapsedShort((item.endedAt ?? item.createdAt) - item.createdAt);
    const opens = !item.streaming && body !== '';
    useOpenForFind(item.id, 'text', setOpen);

    if (item.streaming) {
        return (
            <Line icon={<Spinner size={12} className="text-status-running" />} side={<Elapsed startedAt={item.createdAt} />}>
                <span className="min-w-0 truncate text-text">{live || t('rows.thinking.live')}</span>
            </Line>
        );
    }

    return (
        <div data-find-item={item.id}>
            <Line
                icon={<Icon icon={Brain} size={12} />}
                side={title !== '' && <span className={LINE_SIDE}>{item.stopped ? t('rows.thinking.stoppedAfter', { duration }) : duration}</span>}
                open={open && opens}
                onToggle={opens ? () => setOpen((was) => !was) : undefined}
            >
                <span data-find-field="text" className={clsx('min-w-0', opens && !open ? 'truncate' : 'wrap-anywhere')}>
                    {title === '' ? t(item.stopped ? 'rows.thinking.stoppedFor' : 'rows.thinking.thoughtFor', { duration }) : title}
                </span>
            </Line>
            {open && opens && (
                <div data-find-field="text" className={clsx(LINE_BODY, 'select-text')}>
                    <Markdown text={body} muted />
                </div>
            )}
        </div>
    );
}

const NOTE_ICON = {
    info: <Icon icon={Info} size={12} />,
    warning: <Icon icon={TriangleAlert} size={12} />,
    error: <Icon icon={CircleAlert} size={12} />
};

interface NoteRowProps {
    id: string;
    level: 'info' | 'warning' | 'error';
    text: string;
    from?: string;
    said?: true;
    /* When the host said it. */
    at?: number;

    /* The chat the note is in and the background task its message waits for, which the note offers to stop. */
    chatId?: string;
    stops?: string;

    /* The account whose login no longer works, which the note offers to log in again. */
    signIn?: { account: string };
}

/*
 * A line from the machine in the thread. A note of more than one line (a summary a fork sent back)
 * shows its first line and folds the rest open as markdown; one that came from a fork leads to it. One the
 * person can do something about, a login that no longer works, is a card with a button.
 */
export function NoteRow({ id, level, text, from, said, at, chatId, stops, signIn }: NoteRowProps) {
    const { saidBy } = useChatHost();

    if (said && saidBy !== undefined) {
        return <HostSaidRow id={id} text={text} author={saidBy} at={at} />;
    }

    const line = <NoteLine id={id} level={level} text={text} from={from} chatId={chatId} stops={stops} />;

    return chatId !== undefined && signIn !== undefined ? (
        <SignInNote id={id} text={text} chatId={chatId} accountId={signIn.account}>
            {line}
        </SignInNote>
    ) : (
        line
    );
}

/* An item of a newer host this version cannot read: one muted line in its place, with nothing on it to act on. */
export function UnknownRow({ id, waits }: { id: string; waits: boolean }) {
    const { t } = useTranslation('agent-chat');
    const words = useHostUnknownItemWords();
    const text = waits ? (words?.request ?? t('rows.unknown.request')) : (words?.item ?? t('rows.unknown.item'));

    return (
        <div data-find-item={id}>
            <Line icon={NOTE_ICON.info} tone={waits ? 'waiting' : undefined}>
                <span data-find-field="summary" className="min-w-0 select-text">
                    {text}
                </span>
            </Line>
        </div>
    );
}

const NOTE_TONE = { info: undefined, warning: 'waiting', error: 'failed' } as const;

function NoteLine({ id, level, text, from, chatId, stops }: Pick<NoteRowProps, 'id' | 'level' | 'text' | 'from' | 'chatId' | 'stops'>) {
    const waits = from !== undefined && id.startsWith(WAITING_NOTE_PREFIX);
    // What a person can stop or has to answer is offered at once, before they look for it.
    const [open, setOpen] = useState(waits || stops !== undefined);
    const breakAt = text.indexOf('\n');
    const head = breakAt === -1 ? text : text.slice(0, breakAt);
    const rest = breakAt === -1 ? '' : text.slice(breakAt + 1).trim();
    const opens = rest !== '' || from !== undefined || stops !== undefined;
    useOpenForFind(id, 'output', setOpen);

    return (
        <div data-find-item={id}>
            <Line
                icon={from === undefined ? NOTE_ICON[level] : <Icon icon={waits ? Bot : GitFork} size={12} />}
                tone={waits ? 'waiting' : NOTE_TONE[level]}
                open={open && opens}
                onToggle={opens ? () => setOpen((was) => !was) : undefined}
            >
                <span data-find-field="summary" className={clsx('min-w-0 wrap-anywhere', !opens && 'select-text')}>
                    {head}
                </span>
            </Line>
            {open && opens && (
                <div className={clsx(LINE_BODY, 'flex flex-col items-start gap-2 text-xs text-text-muted')}>
                    {rest !== '' && (
                        <div data-find-field="output" className="max-w-full select-text">
                            <MessageMarkdown text={rest} />
                        </div>
                    )}
                    {from !== undefined && <OpenChatButton chatId={from} label={waits ? 'openWaiting' : 'openFork'} />}
                    {chatId !== undefined && stops !== undefined && <StopTaskButton chatId={chatId} taskId={stops} />}
                </div>
            )}
        </div>
    );
}

/* Stop on a note about a message that waits for a background task, for as long as the chat runs that task. */
function StopTaskButton({ chatId, taskId }: { chatId: string; taskId: string }) {
    const { t } = useTranslation('agent-chat');
    const stop = useStopTask(chatId);
    const runs = useChatRow(chatId, (row) => row?.info.background?.some((task) => task.id === taskId) === true);

    if (!runs) {
        return null;
    }

    return (
        <Button size="xs" variant="secondary" onClick={() => stop(taskId)}>
            {t('activity.stop')}
        </Button>
    );
}

interface SignInNoteProps {
    id: string;
    text: string;
    chatId: string;
    accountId: string;
    /* The note as a line, for a host that cannot run the login or no longer has the account. */
    children: ReactNode;
}

/* A note about a login that no longer works, as a card that offers to log in again. */
function SignInNote({ id, text, chatId, accountId, children }: SignInNoteProps) {
    const { t } = useTranslation('agent-chat');
    const { openLogin } = useChatHost();
    const scopeId = useChatScope().id;
    const kind = useChatRow(chatId, (row) => row?.info.provider);
    const blocked = useHostLoginBlocked(scopeId);
    const accounts = useProviderAccounts((row) => row.accounts);
    const providerName = useProviders((row) => row.providers.find((entry) => entry.kind === kind)?.name);
    const entry = kind === undefined ? undefined : accountsOfKind(accounts, kind).find((candidate) => candidate.id === accountId);

    if (openLogin === null || kind === undefined || entry === undefined || accountLoginOf(accounts, kind) !== 'terminal') {
        return children;
    }

    const button = (
        <Button
            size="sm"
            variant="primary"
            disabled={blocked !== null}
            onClick={() => void openLogin(scopeId, kind, accountId, accountName(entry, providerName ?? kind))}
        >
            {t('rows.note.logIn')}
        </Button>
    );

    return (
        <div data-find-item={id} className="flex items-center gap-2 rounded-lg border border-status-needs-you/35 py-2 pr-2 pl-3 text-xs text-text">
            <span className={clsx(ROW_GUTTER, 'text-status-error')}>{NOTE_ICON.error}</span>
            <span data-find-field="summary" className="min-w-0 grow wrap-anywhere select-text">
                {text}
            </span>
            {blocked === null ? (
                button
            ) : (
                <Tooltip label={blocked}>
                    <span className="inline-flex">{button}</span>
                </Tooltip>
            )}
        </div>
    );
}

/* "Open fork" on a note a fork sent, or "Open to answer" on one about a waiting child, while that chat is still in the project. */
function OpenChatButton({ chatId, label }: { chatId: string; label: 'openFork' | 'openWaiting' }) {
    const { t } = useTranslation('agent-chat');
    const place = useHostChatPlace(chatId);

    if (place.title === null) {
        return null;
    }

    return (
        <Button size="xs" variant="secondary" onClick={place.go}>
            {t(`rows.note.${label}`)}
        </Button>
    );
}

/*
 * The header of a turn the agent started itself, in place of a message of the person. What the
 * sub-agent came back with lives on its own row, which the header opens when the CLI named it.
 */
export function AgentTurnRow({ label, wakeup = false, at, onOpen }: { label: string; wakeup?: boolean; at?: number; onOpen?: () => void }) {
    const { t } = useTranslation('agent-chat');
    useFormatLocale();

    const content = (
        <>
            <span className={ROW_GUTTER}>
                <Icon icon={wakeup ? Clock : Bot} size={12} />
            </span>
            <span className={clsx('min-w-0 grow truncate', onOpen === undefined && 'select-text')}>{label}</span>
            {at !== undefined && (
                <time dateTime={new Date(at).toISOString()} className={LINE_SIDE}>
                    {formatClock(at)}
                </time>
            )}
        </>
    );

    const line = 'mb-3 flex w-full items-center gap-2 text-left text-xs text-text-muted';

    // A header with nowhere to go is text to read and copy; one that opens a row is a button.
    if (onOpen === undefined) {
        return <div className={line}>{content}</div>;
    }

    return (
        <button
            type="button"
            ref={threadMenuActions([{ id: 'subagent.open', group: 'open', label: t('common.action.open'), icon: ArrowUpRight, run: onOpen }])}
            className={clsx(line, 'hover:text-text')}
            onClick={onOpen}
        >
            {content}
        </button>
    );
}

/* Where the context was compacted: what stands above is still there for the reader, but only a summary to the agent. */
export function CompactionRow({ preTokens, postTokens }: { preTokens: number | null; postTokens?: number }) {
    const { t } = useTranslation('agent-chat');

    // A size the CLI did not name is left out rather than guessed.
    const text = preTokens
        ? postTokens === undefined
            ? t('rows.compaction.from', { tokens: formatTokens(preTokens) })
            : t('rows.compaction.fromTo', { from: formatTokens(preTokens), to: formatTokens(postTokens) })
        : postTokens === undefined
          ? t('rows.compaction.plain')
          : t('rows.compaction.to', { tokens: formatTokens(postTokens) });

    return (
        <Line icon={<Icon icon={Minimize2} size={12} />}>
            <Tooltip label={t('rows.compaction.summary')}>
                <span className="min-w-0 truncate">{text}</span>
            </Tooltip>
        </Line>
    );
}

/* Where the model or effort changed, so a reader can tell which answers came from which. */
export function SelectionSwitchRow({ chatId, from, to }: { chatId: string; from: ModelSelection; to: ModelSelection }) {
    const { t } = useTranslation('agent-chat');
    const provider = useChatRow(chatId, (row) => row?.info.provider);
    const models = useProviders((s) => s.providers.find((entry) => entry.kind === provider)?.models);
    const text = selectionSwitchText(from, to, models);

    if (text === null) {
        return null;
    }

    return (
        <Line icon={provider === undefined ? <Icon icon={Cpu} size={12} /> : <CliMark kind={provider} size={12} />}>
            <Tooltip label={t('rows.selectionSwitch.summary')}>
                <span className="min-w-0 truncate">{t('rows.selectionSwitch.label', { from: text.from, to: text.to })}</span>
            </Tooltip>
        </Line>
    );
}

/* The outcome of a permission request, one quiet line; the request itself lived on the composer. Only a refusal has a color. */
export function ApprovalHistoryRow({ item }: { item: ChatApprovalItem }) {
    const { t } = useTranslation('agent-chat');

    if (item.decision === 'pending') {
        return null;
    }

    const allowed = item.decision === 'allow' || item.decision === 'allow-always';
    const denied = item.decision === 'deny';
    const outcome = t(`rows.approval.${item.decision}`);
    const summary = toolLine(item.toolName, item.input);

    return (
        <Line
            icon={<Icon icon={Hand} size={12} />}
            tone={denied ? 'failed' : undefined}
            side={allowed ? undefined : <span className={denied ? 'shrink-0 text-status-error' : LINE_SIDE}>{outcome}</span>}
        >
            {allowed && <span className="shrink-0">{outcome}</span>}
            {/* A command or a file says itself what was asked; anything else is named after its tool. */}
            {(summary === '' || toolEntry(item.toolName) === undefined) && <span className="shrink-0">{item.toolName}</span>}
            {summary !== '' && (
                <span className="min-w-0 truncate font-mono text-code">
                    {toolSummaryIsPath(item.toolName, item.input) ? <MiddleTruncate text={summary} /> : summary}
                </span>
            )}
        </Line>
    );
}

/* What became of a request for a secret, one quiet line; the card that asked for it lived elsewhere and the value is never here. */
export function SecretRow({ item }: { item: ChatSecretItem }) {
    const { t } = useTranslation('agent-chat');

    return (
        <div data-find-item={item.id}>
            <Line
                icon={<Icon icon={Shield} size={12} />}
                tone={item.outcome === 'declined' ? 'failed' : undefined}
                side={<span className={item.outcome === 'declined' ? 'shrink-0 text-status-error' : LINE_SIDE}>{t(`rows.secret.${item.outcome}`)}</span>}
            >
                <span data-find-field="summary" className="min-w-0 truncate select-text">
                    {item.label}
                </span>
            </Line>
        </div>
    );
}

/* The questions a person was asked and what they answered, a line each; the form itself lived on the composer. */
export function QuestionHistoryRow({ item }: { item: ChatQuestionItem }) {
    const { t } = useTranslation('agent-chat');
    let outcome: string | null = null;

    if (item.state === 'cancelled') {
        outcome = t('rows.question.notAnswered');
    } else if (item.state === 'dismissed') {
        outcome = t('rows.question.dismissed');
    }

    return item.questions.map((question) => (
        <Line
            key={question.id}
            icon={<Icon icon={MessageCircleQuestionMark} size={12} />}
            side={outcome === null ? undefined : <span className={LINE_SIDE}>{outcome}</span>}
        >
            <span className="min-w-0 select-text">
                {question.question}
                {item.state === 'answered' && item.answers?.[question.id] !== undefined && (
                    <span className="ml-1.5 text-text">{item.answers[question.id]}</span>
                )}
            </span>
        </Line>
    ));
}
