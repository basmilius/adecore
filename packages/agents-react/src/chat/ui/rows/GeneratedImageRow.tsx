import type { ChatAttachment, ChatThinkingItem, ChatToolItem } from '@adecore/agent-contracts';
import { Button, ButtonGroup, copyText, ErrorBoundary, FileIcon, Icon, IconButton, Menu, Spinner, Surface } from '@adecore/ui';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { Check, Copy, Ellipsis, ExternalLink, FolderDown, ImageIcon, Maximize2 } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import { useHostAttachmentUrl } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { useCurrentItem } from '../../../state/chats';
import { formatBytes } from '../../attachments';
import { attachmentAspect, generatedImageView, type GeneratedImageFailure } from '../../logic/generated-image';
import { splitThought } from '../../logic/thought';
import { toolStartedAt } from '../../logic/tools';
import { CHIP_IN_MESSAGE, MENTION_TONE } from '../chips';
import { useFileLinkCwd, useOpenFileLink } from '../file-links';
import { HostMenuItems } from '../HostMenuItems';
import { ROW_GUTTER } from '../icons';
import { ImageThumb } from '../ImageView';
import { useFlash } from '../use-flash';
import { Elapsed } from '../WorkflowAgentLine';
import { Line, LineChevron } from './Line';
import { CARD_FRAME, CARD_HEAD, LINE_NAME, LINE_QUIET } from './line-look';
import { WorkRow } from './WorkRows';

const SAVED_FLASH_MS = 2000;

// Where each image went, so a row the thread unmounts while scrolling still says so when it comes back.
const savedPaths = new Map<string, string>();

function failureText(failure: GeneratedImageFailure, t: TFunction<'agent-chat'>): string | undefined {
    switch (failure.kind) {
        case 'provider':
            return failure.message ?? undefined;
        case 'empty':
            return t('generatedImage.empty');
        case 'not-image':
            return t('generatedImage.notImage');
        case 'too-large':
            return t('generatedImage.tooLarge', { size: formatBytes(failure.limit) });
    }
}

/* The file a saved image became, which opens where the app opens a file link. */
function SavedFile({ path }: { path: string }) {
    const cwd = useFileLinkCwd();
    const { id } = useChatScope();
    const { fileLinks } = useChatHost();
    const openFileLink = useOpenFileLink();

    const chip = (
        <>
            <FileIcon path={path} size={14} />
            <span className="truncate">{path}</span>
        </>
    );

    if (fileLinks === null) {
        return <span className={clsx(CHIP_IN_MESSAGE, MENTION_TONE)}>{chip}</span>;
    }

    return (
        <button
            type="button"
            className={clsx(CHIP_IN_MESSAGE, MENTION_TONE, 'hover:brightness-95')}
            data-file-path={path}
            onClick={() => openFileLink(cwd, { path, directory: false }, id)}
        >
            {chip}
        </button>
    );
}

function ReadyImage({ chatId, attachment, prompt, transparent }: { chatId: string; attachment: ChatAttachment; prompt: string | null; transparent: boolean }) {
    const { t } = useTranslation('agent-chat');
    const { id: scopeId } = useChatScope();
    const { attachments } = useChatHost();
    const source = useHostAttachmentUrl(scopeId, chatId, attachment.id);
    const savedKey = `${scopeId}\n${chatId}\n${attachment.id}`;
    const [expanded, setExpanded] = useState(true);
    const [lightbox, setLightbox] = useState(false);
    const [saving, setSaving] = useState(false);
    const [savedPath, setSavedPath] = useState(() => savedPaths.get(savedKey) ?? null);
    const [savedFlash, flashSaved] = useFlash(SAVED_FLASH_MS);
    const missing = source.failure !== null;
    const aspect = attachmentAspect(attachment);
    const { open, saveToProject } = attachments;
    const extra = attachments.actions?.(scopeId, chatId, attachment) ?? [];

    const detail = [
        attachment.width !== undefined && attachment.height !== undefined
            ? t('generatedImage.dimensions', { width: attachment.width, height: attachment.height })
            : null,
        formatBytes(attachment.size),
        transparent ? t('generatedImage.transparent') : null
    ]
        .filter((part) => part !== null)
        .join(', ');

    const openFile = open === undefined ? undefined : () => open(scopeId, chatId, attachment.id, attachment.name);

    const save =
        saveToProject === undefined
            ? undefined
            : async (): Promise<void> => {
                  setSaving(true);

                  try {
                      const path = await saveToProject(scopeId, chatId, attachment.id, attachment.name);

                      if (path !== null) {
                          savedPaths.set(savedKey, path);
                          setSavedPath(path);
                          flashSaved();
                      }
                  } catch {
                      // The host's dialog shows why; the row stays as it was.
                  }

                  setSaving(false);
              };

    const lightboxActions = (
        <>
            {openFile !== undefined && <IconButton icon={ExternalLink} size="sm" label={t('generatedImage.open')} onClick={openFile} />}
            {save !== undefined && <IconButton icon={FolderDown} size="sm" label={t('generatedImage.save')} disabled={saving} onClick={() => void save()} />}
        </>
    );

    const head = (
        <button type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span className={ROW_GUTTER}>
                <Icon icon={ImageIcon} size={12} />
            </span>
            <span className="flex min-w-0 grow items-baseline gap-2">
                <span className={LINE_NAME}>{t('generatedImage.label')}</span>
                <span className={clsx(LINE_QUIET, 'tabular-nums')}>{detail}</span>
            </span>
            <LineChevron open={expanded} />
        </button>
    );

    if (!expanded) {
        return <div className={CARD_FRAME}>{head}</div>;
    }

    return (
        <div className={CARD_FRAME}>
            {head}
            <div className="flex max-w-90 flex-col gap-2 pr-3 pb-3 pl-9">
                <div
                    className={clsx(
                        'group/image relative',
                        aspect === undefined && 'w-fit',
                        transparent && source.url !== null && 'chat-checkerboard rounded-lg'
                    )}
                >
                    <ImageThumb
                        source={source}
                        alt={attachment.name}
                        aspect={aspect}
                        className={aspect === undefined ? 'max-h-90 max-w-full object-contain' : undefined}
                        actions={lightboxActions}
                        open={lightbox}
                        onOpenChange={setLightbox}
                        menu={[
                            openFile !== undefined && { id: 'image.open', group: 'open', label: t('generatedImage.open'), icon: ExternalLink, run: openFile },
                            save !== undefined && {
                                id: 'image.save',
                                group: 'open',
                                label: t('generatedImage.save'),
                                icon: FolderDown,
                                disabled: saving,
                                run: () => void save()
                            },
                            prompt !== null && {
                                id: 'image.copyPrompt',
                                group: 'copy',
                                label: t('generatedImage.copyPrompt'),
                                icon: Copy,
                                run: () => copyText(prompt)
                            }
                        ]}
                    />
                    {source.url !== null && (
                        <Surface
                            role="toolbar"
                            aria-label={t('generatedImage.actions')}
                            className="absolute top-2 right-2 rounded-lg p-0.5 opacity-0 transition-opacity group-focus-within/image:opacity-100 group-hover/image:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100"
                        >
                            <ButtonGroup>
                                <IconButton icon={Maximize2} size="sm" label={t('generatedImage.openLarge')} onClick={() => setLightbox(true)} />
                                {(prompt !== null || extra.length > 0) && (
                                    <Menu.Root>
                                        <IconButton icon={Ellipsis} size="sm" label={t('generatedImage.more')} render={<Menu.Trigger />} />
                                        <Menu.Popup align="end">
                                            {prompt !== null && (
                                                <Menu.Item onClick={() => copyText(prompt)}>
                                                    <Icon icon={Copy} size={14} /> {t('generatedImage.copyPrompt')}
                                                </Menu.Item>
                                            )}
                                            <HostMenuItems actions={extra} />
                                        </Menu.Popup>
                                    </Menu.Root>
                                )}
                            </ButtonGroup>
                        </Surface>
                    )}
                </div>
                {(openFile !== undefined || save !== undefined) && (
                    <div className="flex items-center gap-1.5">
                        {openFile !== undefined && (
                            <Button size="xs" variant="secondary" disabled={missing} onClick={openFile}>
                                {t('generatedImage.open')}
                            </Button>
                        )}
                        {save !== undefined && (
                            <Button size="xs" variant="secondary" disabled={missing || saving || savedFlash} onClick={() => void save()}>
                                {savedFlash ? (
                                    <>
                                        <Icon icon={Check} size={12} /> {t('generatedImage.saved')}
                                    </>
                                ) : (
                                    t('generatedImage.save')
                                )}
                            </Button>
                        )}
                    </div>
                )}
                {savedPath !== null && !savedFlash && (
                    <div className="flex min-w-0 items-center gap-1.5 text-xs text-text-muted">
                        <Trans t={t} i18nKey="generatedImage.savedTo" values={{ path: savedPath }} components={{ file: <SavedFile path={savedPath} /> }} />
                    </div>
                )}
            </div>
        </div>
    );
}

/*
 * The row of an image generation: a line while it is made, with the thought that led to it, and after that
 * a card that stands open, since the image is the result a person came for. It opens large in the lightbox
 * and offers what the host lets a person do with it. A failure is a failed tool line, with the reason as its detail.
 */
export function GeneratedImageRow({ chatId, tool: derived, thought }: { chatId: string; tool: ChatToolItem; thought?: ChatThinkingItem | undefined }) {
    const { t } = useTranslation('agent-chat');
    const tool = useCurrentItem(chatId, derived);
    const view = generatedImageView(tool);

    switch (view.state) {
        case 'generating':
            return (
                <Line icon={<Spinner size={12} className="text-status-running" />} side={<Elapsed startedAt={toolStartedAt(tool)} />}>
                    <span className={LINE_NAME}>{t('generatedImage.generating')}</span>
                    {thought !== undefined && <span className={LINE_QUIET}>{splitThought(thought.text).title}</span>}
                </Line>
            );
        case 'failed':
            return (
                <WorkRow
                    tool={tool}
                    icon={<Icon icon={ImageIcon} size={12} />}
                    label={t('generatedImage.generating')}
                    detail={failureText(view.failure, t) ?? ''}
                    failed
                />
            );
        case 'ready':
            return (
                <ErrorBoundary label={t('generatedImage.renderFailed')} resetKeys={[view.attachment]} compact className="relative rounded-lg">
                    <ReadyImage chatId={chatId} attachment={view.attachment} prompt={view.prompt} transparent={view.transparent} />
                </ErrorBoundary>
            );
    }
}
