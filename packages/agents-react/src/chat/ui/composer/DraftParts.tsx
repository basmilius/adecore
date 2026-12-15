import { ContextMenu, Icon, IconButton, Tooltip } from '@adecore/ui';
import { CornerLeftUp, Paperclip, TextCursorInput, X } from 'lucide-react';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatScope } from '../../../scope';
import { formatBytes, uploadBytes } from '../../attachments';
import type { DraftFile } from '../../image-refs';
import { jumpToTimelineItem } from '../../timeline-scroll';
import { UploadThumb } from '../UploadThumb';
import { writeImagePillDrag } from './chip-paste';

const ROW = 'px-5 pt-4 @max-md/composer:px-3.5 @max-md/composer:pt-3';

interface DraftQuoteProps {
    chatId: string;
    quote: string;
    /* The reply the quote came from, which a click scrolls to; null for a quote that names none. */
    source: string | null;
    onRemove(): void;
    onSourceGone(): void;
}

export function DraftQuote({ chatId, quote, source, onRemove, onSourceGone }: DraftQuoteProps) {
    const { t } = useTranslation('agent-chat');
    const scope = useChatScope();
    const goToSource = source === null ? null : () => void jumpToTimelineItem(scope.keyOf(chatId), source, { flash: true, onMissing: onSourceGone });

    return (
        <ContextMenu.Root>
            <ContextMenu.Trigger className={`flex items-center gap-2 ${ROW}`}>
                {goToSource === null ? (
                    <span className="min-w-0 grow truncate border-l-2 border-border-strong pl-2.5 text-xs text-text-muted">{quote}</span>
                ) : (
                    <Tooltip label={t('composer.quote.goToSource')}>
                        <button
                            type="button"
                            className="min-w-0 grow truncate border-l-2 border-border-strong pl-2.5 text-left text-xs text-text-muted hover:text-text"
                            onClick={goToSource}
                        >
                            {quote}
                        </button>
                    </Tooltip>
                )}
                <IconButton icon={X} size="2xs" label={t('composer.quote.remove')} onClick={onRemove} />
            </ContextMenu.Trigger>
            <ContextMenu.Popup>
                {goToSource !== null && (
                    <>
                        <ContextMenu.Item onClick={goToSource}>
                            <Icon icon={CornerLeftUp} size={14} /> {t('composer.quote.goToSource')}
                        </ContextMenu.Item>
                        <ContextMenu.Separator />
                    </>
                )}
                <RemoveItem onRemove={onRemove} />
            </ContextMenu.Popup>
        </ContextMenu.Root>
    );
}

function RemoveItem({ onRemove }: { onRemove(): void }) {
    const { t } = useTranslation('agent-chat');

    return (
        <ContextMenu.Item className="text-status-error" onClick={onRemove}>
            <Icon icon={X} size={14} /> {t('common.action.remove')}
        </ContextMenu.Item>
    );
}

interface DraftAttachmentsProps {
    files: readonly DraftFile[];
    /* The picture whose pills are under the pointer or the focus, by its key. */
    lit: string | null;
    /* The pointer or the focus is on a picture, or left it. */
    onLit(key: string | null): void;
    onRemove(key: string): void;
    /* Names a picture once more, at the caret. */
    onName(key: string): void;
}

const BADGE = 'pointer-events-none absolute bottom-1 rounded-sm px-1 text-xs font-medium tabular-nums';

/*
 * The files the message carries: a picture as a thumbnail under the number its pills have, anything
 * else by its name and size. A thumbnail and its pills light up together, and dragging one into the
 * text names its picture once more.
 */
export function DraftAttachments({ files, lit, onLit, onRemove, onName }: DraftAttachmentsProps) {
    const { t } = useTranslation('agent-chat');

    return (
        <div className={`flex flex-wrap gap-2 ${ROW}`}>
            {files.map(({ upload, key, n, times }) => (
                <ContextMenu.Root key={key}>
                    <ContextMenu.Trigger
                        className="group/thumb relative"
                        {...(n === null
                            ? {}
                            : {
                                  draggable: true,
                                  'data-image-key': key,
                                  onDragStart: (e: DragEvent<HTMLElement>) => {
                                      writeImagePillDrag(e.dataTransfer, key);
                                      e.dataTransfer.effectAllowed = 'copy';
                                  },
                                  onMouseEnter: () => onLit(key),
                                  onMouseLeave: () => onLit(null),
                                  onFocus: () => onLit(key),
                                  onBlur: () => onLit(null)
                              })}
                    >
                        {n === null ? (
                            <span className="flex h-14 w-36 flex-col justify-center gap-0.5 rounded-lg border border-border bg-surface-sunken px-2.5">
                                <span className="flex items-center gap-1.5 text-xs text-text">
                                    <Icon icon={Paperclip} size={12} className="shrink-0 text-text-faint" />
                                    <span className="truncate">{upload.name}</span>
                                </span>
                                <span className="pl-5 text-xs text-text-faint">{formatBytes(uploadBytes(upload))}</span>
                            </span>
                        ) : (
                            <Tooltip
                                label={`${t('attachments.image.label', { n })}: ${times === 0 ? t('attachments.image.unnamed') : t('attachments.image.named', { count: times })}`}
                            >
                                <span className="block">
                                    <UploadThumb upload={upload} lit={lit === key} />
                                    <span aria-hidden className={`${BADGE} left-1 bg-surface-raised text-text`}>
                                        {n}
                                    </span>
                                    {times > 1 && (
                                        <span aria-hidden className={`${BADGE} right-1 bg-accent text-accent-text`}>
                                            {t('attachments.image.times', { count: times })}
                                        </span>
                                    )}
                                </span>
                            </Tooltip>
                        )}
                        {n !== null && (
                            <IconButton
                                icon={TextCursorInput}
                                size="2xs"
                                label={t('attachments.image.mention')}
                                className="absolute -top-1.5 -left-1.5 border border-border bg-surface-raised opacity-0 transition-opacity group-hover/thumb:opacity-100 focus-visible:opacity-100"
                                // The editor keeps the caret it has; the press would otherwise take the focus first.
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => onName(key)}
                            />
                        )}
                        <IconButton
                            icon={X}
                            size="2xs"
                            label={t('composer.removeAttachment', { name: upload.name })}
                            className="absolute -top-1.5 -right-1.5 border border-border bg-surface-raised opacity-0 transition-opacity group-hover/thumb:opacity-100 focus-visible:opacity-100"
                            onClick={() => onRemove(key)}
                        />
                    </ContextMenu.Trigger>
                    <ContextMenu.Popup>
                        {n !== null && (
                            <>
                                <ContextMenu.Item onClick={() => onName(key)}>
                                    <Icon icon={TextCursorInput} size={14} /> {t('attachments.image.mention')}
                                </ContextMenu.Item>
                                <ContextMenu.Separator />
                            </>
                        )}
                        <RemoveItem onRemove={() => onRemove(key)} />
                    </ContextMenu.Popup>
                </ContextMenu.Root>
            ))}
        </div>
    );
}
