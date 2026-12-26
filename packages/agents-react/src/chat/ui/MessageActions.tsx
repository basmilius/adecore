import { ButtonGroup, IconButton, Tooltip } from '@adecore/ui';
import { formatClock, formatDateTime, useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import { Bookmark, Check, Copy, GitFork } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatThreadItem } from '../../chat-sink';
import { useChatHost } from '../../host/host';
import type { TimelineRow } from '../../host/timeline-row';
import { useChatScope } from '../../scope';
import { useChatRow, useChats } from '../../state/chats';
import { useProviders } from '../../state/providers';
import { placeBookmark } from '../bookmarks';
import { canForkWith } from '../logic/fork';
import { markdownOf, messageTextOf } from '../logic/timeline-copy';
import { copyWithChips, messageClipboardChips } from './chip-clipboard';
import type { ReferenceLookup } from './reference-lookup';
import { useProvidedReferenceLookupRef, useReferenceLookup } from './thread-references';
import { TIMESTAMP_FORMAT } from './timestamp-format';

const COPIED_MS = 1500;

type MessageRow = Extract<TimelineRow, { kind: 'user' | 'assistant' }>;

const visibleTextCache = new WeakMap<ChatThreadItem, boolean>();

function hasVisibleText(item: ChatThreadItem): boolean {
    if (item.kind !== 'user' && item.kind !== 'assistant') {
        return false;
    }

    const cached = visibleTextCache.get(item);

    if (cached !== undefined) {
        return cached;
    }

    const visible = /\S/.test(item.text);
    visibleTextCache.set(item, visible);

    return visible;
}

function MessageActionsBody({ chatId, row, lookupRef }: { chatId: string; row: MessageRow; lookupRef: RefObject<ReferenceLookup> }) {
    const { t } = useTranslation('agent-chat');
    useFormatLocale();
    const scope = useChatScope();
    const host = useChatHost();
    const { fork } = host;
    const turnId = row.item.turnId;

    // Every selector runs on every streamed word of the thread, so each returns a narrow primitive.
    const bookmarked = useChatRow(chatId, (chat) => chat?.bookmarks?.some((candidate) => candidate.itemId === row.id) === true);

    const forkProvider = useChatRow(chatId, (chat) => {
        if (turnId === null || fork === null) {
            return null;
        }

        const info = chat?.info;
        const turn = chat?.structure[turnId];

        if (info === undefined || info.agentSessionId === null || info.activeTurnId !== null || turn?.kind !== 'turn' || turn.state === 'running') {
            return null;
        }

        return info.provider;
    });

    const canFork = useProviders((state) => {
        if (forkProvider === null || !state.loaded) {
            return false;
        }

        const provider = state.providers.find((entry) => entry.kind === forkProvider);

        return provider !== undefined && canForkWith(provider);
    });

    const copyState = useChatRow(chatId, (chat) => {
        const item = chat?.items[row.id];

        if (item === undefined) {
            return 'empty';
        }

        if (item.kind === 'assistant' && item.streaming) {
            return 'streaming';
        }

        return hasVisibleText(item) ? 'copyable' : 'empty';
    });

    const streaming = copyState === 'streaming';
    const hasText = copyState === 'copyable';
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!copied) {
            return;
        }

        const timer = setTimeout(() => setCopied(false), COPIED_MS);

        return () => clearTimeout(timer);
    }, [copied]);

    // The row was derived from the structure, which a delta leaves alone; the text to copy is the one held now.
    const copy = (plain: boolean): void => {
        const item = useChats.getState().byKey[scope.keyOf(chatId)]?.items[row.id];
        const current = item?.kind === row.kind ? ({ ...row, item } as MessageRow) : row;
        const text = (plain ? null : markdownOf(current)) ?? messageTextOf(current);

        if (text !== null) {
            copyWithChips(messageClipboardChips(current.item, text, lookupRef.current));
            setCopied(true);
        }
    };

    return (
        <div
            role="toolbar"
            aria-label={t('timeline.actions.label')}
            className={clsx(
                'flex h-7 items-center gap-2 opacity-0 transition-opacity group-has-focus-visible/message:opacity-100 group-hover/message:opacity-100',
                row.kind === 'user' && 'mt-1.5 justify-end'
            )}
        >
            {!streaming && (
                <ButtonGroup render={<span />}>
                    {!bookmarked && (
                        <IconButton icon={Bookmark} size="sm" label={t('bookmarks.add')} onClick={() => void placeBookmark(scope, host, chatId, row.id)} />
                    )}
                    {canFork && turnId !== null && fork !== null && (
                        <IconButton icon={GitFork} size="sm" label={t('timeline.menu.forkFromHere')} onClick={() => fork(chatId, turnId)} />
                    )}
                    {hasText && (
                        <IconButton
                            icon={copied ? Check : Copy}
                            size="sm"
                            label={copied ? t('timeline.actions.copied') : t('timeline.menu.copyMessage')}
                            onClick={(e) => copy(e.shiftKey)}
                        />
                    )}
                </ButtonGroup>
            )}
            {!streaming && host.renderMessageActions?.({ chatId, id: row.id, kind: row.kind, text: row.item.text })}
            <Tooltip label={formatDateTime(row.item.createdAt, TIMESTAMP_FORMAT)}>
                <time
                    dateTime={new Date(row.item.createdAt).toISOString()}
                    className={clsx('shrink-0 text-xs text-text-faint tabular-nums select-none', row.kind === 'assistant' && 'order-first')}
                >
                    {formatClock(row.item.createdAt)}
                </time>
            </Tooltip>
        </div>
    );
}

function StandaloneMessageActions({ chatId, row }: { chatId: string; row: MessageRow }) {
    const lookup = useReferenceLookup(chatId);
    const lookupRef = useRef(lookup);

    useLayoutEffect(() => {
        lookupRef.current = lookup;
    }, [lookup]);

    return <MessageActionsBody chatId={chatId} row={row} lookupRef={lookupRef} />;
}

/* Hidden actions keep their height, so hovering never forces the virtualizer to remeasure. */
export function MessageActions({ chatId, row }: { chatId: string; row: MessageRow }) {
    const { id } = useChatScope();
    const lookupRef = useProvidedReferenceLookupRef(id, chatId);

    if (lookupRef === null) {
        return <StandaloneMessageActions chatId={chatId} row={row} />;
    }

    return <MessageActionsBody chatId={chatId} row={row} lookupRef={lookupRef} />;
}
