import { ContextMenu, FileIcon, Icon, IconButton, Tooltip } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { CornerLeftUp, TextCursorInput, X } from 'lucide-react';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatScope } from '../../../scope';
import { formatBytes, uploadBytes } from '../../attachments';
import type { DraftFile } from '../../image-refs';
import { jumpToTimelineItem } from '../../timeline-scroll';
import { ATTACHMENT_LIT, ATTACHMENT_NUMBER, ATTACHMENT_TIMES } from '../chips';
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
    /* The file whose pills are under the pointer or the focus, by its key. */
    lit: string | null;
    /* The pointer or the focus is on a file, or left it. */
    onLit(key: string | null): void;
    onRemove(key: string): void;
    /* Names a file once more, at the caret. */
    onName(key: string): void;
}

/* Where the number and the count stand on a thumbnail: in its bottom corners, over the picture. */
const ON_THUMB = 'pointer-events-none absolute bottom-1';

/*
 * The files the message carries, each under the number its pills have: a picture as a thumbnail,
 * anything else by the mark of its type, its name and its size. A file and its pills light up
 * together, and dragging one into the text names it once more.
 */
export function DraftAttachments({ files, lit, onLit, onRemove, onName }: DraftAttachmentsProps) {
    const { t } = useTranslation('agent-chat');

    return (
        <div className={`flex flex-wrap gap-2 ${ROW}`}>
            {files.map(({ upload, key, kind, n, times }) => (
                <ContextMenu.Root key={key}>
                    <ContextMenu.Trigger
                        className="group/thumb relative"
                        draggable
                        data-image-key={key}
                        onDragStart={(e: DragEvent<HTMLElement>) => {
                            writeImagePillDrag(e.dataTransfer, key);
                            e.dataTransfer.effectAllowed = 'copy';
                        }}
                        onMouseEnter={() => onLit(key)}
                        onMouseLeave={() => onLit(null)}
                        onFocus={() => onLit(key)}
                        onBlur={() => onLit(null)}
                    >
                        <Tooltip
                            label={`${t(`attachments.${kind}.label`, { n })}: ${times === 0 ? t('attachments.unnamed') : t('attachments.named', { count: times })}`}
                        >
                            {kind === 'file' ? (
                                <span
                                    data-lit={lit === key ? '' : undefined}
                                    className={clsx(
                                        'flex h-14 w-36 flex-col justify-center gap-0.5 rounded-lg border border-border bg-surface-sunken px-2.5',
                                        lit === key && ATTACHMENT_LIT
                                    )}
                                >
                                    <span className="flex items-center gap-1.5 text-xs text-text">
                                        <FileIcon path={upload.name} size={12} className="shrink-0" />
                                        {/* The number below is drawn for the eye; this says it to whoever hears the card, before a name another file may share. */}
                                        <span className="sr-only">{t('attachments.file.label', { n })}</span>
                                        <span className="truncate">{upload.name}</span>
                                    </span>
                                    <span className="flex items-center gap-1.5 text-xs text-text-faint">
                                        <span aria-hidden className={`${ATTACHMENT_NUMBER} bg-surface-raised text-text`}>
                                            {formatNumber(n)}
                                        </span>
                                        <span className="truncate">{formatBytes(uploadBytes(upload))}</span>
                                        {times > 1 && (
                                            <span aria-hidden className={`${ATTACHMENT_TIMES} ml-auto bg-accent text-accent-text`}>
                                                {t('attachments.times', { count: times, times: formatNumber(times) })}
                                            </span>
                                        )}
                                    </span>
                                </span>
                            ) : (
                                <span className="block">
                                    <UploadThumb upload={upload} lit={lit === key} label={t('attachments.image.titled', { n, name: upload.name })} />
                                    <span aria-hidden className={`${ON_THUMB} ${ATTACHMENT_NUMBER} left-1 bg-surface-raised text-text`}>
                                        {formatNumber(n)}
                                    </span>
                                    {times > 1 && (
                                        <span aria-hidden className={`${ON_THUMB} ${ATTACHMENT_TIMES} right-1 bg-accent text-accent-text`}>
                                            {t('attachments.times', { count: times, times: formatNumber(times) })}
                                        </span>
                                    )}
                                </span>
                            )}
                        </Tooltip>
                        <IconButton
                            icon={TextCursorInput}
                            size="2xs"
                            // With the number and the name, so the buttons of two files of one name are told apart.
                            label={t(`attachments.${kind}.mentionOf`, { n, name: upload.name })}
                            className="absolute -top-1.5 -left-1.5 border border-border bg-surface-raised opacity-0 transition-opacity group-hover/thumb:opacity-100 focus-visible:opacity-100"
                            // The editor keeps the caret it has; the press would otherwise take the focus first.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => onName(key)}
                        />
                        <IconButton
                            icon={X}
                            size="2xs"
                            label={t(`attachments.${kind}.removeOf`, { n, name: upload.name })}
                            className="absolute -top-1.5 -right-1.5 border border-border bg-surface-raised opacity-0 transition-opacity group-hover/thumb:opacity-100 focus-visible:opacity-100"
                            onClick={() => onRemove(key)}
                        />
                    </ContextMenu.Trigger>
                    <ContextMenu.Popup>
                        <ContextMenu.Item onClick={() => onName(key)}>
                            <Icon icon={TextCursorInput} size={14} /> {t('attachments.mention')}
                        </ContextMenu.Item>
                        <ContextMenu.Separator />
                        <RemoveItem onRemove={() => onRemove(key)} />
                    </ContextMenu.Popup>
                </ContextMenu.Root>
            ))}
        </div>
    );
}
