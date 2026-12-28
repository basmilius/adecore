import type { UiProps } from '@adecore/intelligent-ui';
import { ErrorBoundary, Icon, Pill, PreviewCard, Tooltip, Wipe } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { Box } from 'lucide-react';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../../host/host';
import { useHostAttachmentUrl } from '../../../../host/host-hooks';
import { CodeStreamingContext } from '../../code-streaming';
import { CodeBlock } from '../../CodeBlock';
import { DisplayImage } from '../../DisplayImage';
import { ImageGroup, ImageThumb } from '../../ImageView';
import { uiChildrenOf, uiNodeLabel, uiNodeText, uiUrlDomain } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { useTruncated } from '../use-truncated';
import { UiLinkChip } from './links';

const NO_NUMBERS: ReadonlyMap<string, number> = new Map();

// The number of every source by its node id, which the list counts in its own order. Empty where they stand on one line.
const SourceNumbers = createContext<ReadonlyMap<string, number>>(NO_NUMBERS);

/* What a file is written in, by its extension, for code that names its file and no language. */
function languageOfFile(path: string): string | undefined {
    return /\.([A-Za-z\d]+)$/.exec(path)?.[1]?.toLowerCase();
}

/*
 * Plain text in the same measure until the node closes, so highlighting never makes it jump. The code reaches the
 * edges of the card; its header names the file, which opens at `start` once the host checked it, or else the language,
 * and holds the button to copy.
 */
export function CodeBlockRenderer({ node, context }: UiRendererProps<UiProps<'CodeBlock'>>) {
    const { language, file, start, highlight } = node.props;
    const filed = file !== undefined && file !== '';
    const labeled = language !== undefined && language !== '';
    const lined = start !== undefined || (highlight !== undefined && highlight.length > 0);

    return (
        <div className={clsx('chat-ui-code chat-ui-bleed', (filed || labeled) && 'chat-ui-code-headed')}>
            {(filed || labeled) && (
                <div className="flex min-h-9 min-w-0 items-center border-b border-border-soft py-1 pr-12 pl-3.5">
                    {filed ? (
                        <UiLinkChip target={{ type: 'File', path: file, line: start }} context={context} />
                    ) : (
                        <span className="min-w-0 truncate font-mono text-2xs text-text-muted">{language}</span>
                    )}
                </div>
            )}
            <CodeStreamingContext.Provider value={!node.complete}>
                <CodeBlock
                    code={uiNodeText(node).replace(/^\n|\n$/g, '')}
                    lang={language ?? (filed ? languageOfFile(file) : undefined) ?? 'text'}
                    lines={lined ? { start, marked: highlight } : undefined}
                />
            </CodeStreamingContext.Provider>
        </div>
    );
}

// Set by a Gallery, so the images inside it draw as cells of its grid.
const GalleryContext = createContext(false);

const CELL_ASPECT = 8 / 5;

/*
 * Its own component, so the host's hook is only called for an image that names an attachment. In a
 * gallery a cell that cannot show its picture says what it was, since the square alone tells nothing.
 */
function AttachedImage({
    scopeId,
    chatId,
    attachmentId,
    alt,
    cell,
    unnamed
}: {
    scopeId: string;
    chatId: string;
    attachmentId: string;
    alt: string;
    cell: boolean;
    unnamed: boolean;
}) {
    const source = useHostAttachmentUrl(scopeId, chatId, attachmentId);

    if (!cell) {
        return <ImageThumb source={source} alt={alt} className="max-h-70 max-w-full object-contain" />;
    }

    return (
        <>
            <ImageThumb source={source} alt={alt} aspect={CELL_ASPECT} />
            {unnamed && source.failure !== null && <figcaption className="text-xs wrap-anywhere text-text-faint">{alt}</figcaption>}
        </>
    );
}

/*
 * An attachment of the chat, never a path or an address the model wrote. An image of the latest
 * generation stays a quiet square until the daemon resolved it to an attachment.
 */
export function ImageRenderer({ node, children, context }: UiRendererProps<UiProps<'Image'>>) {
    const { t } = useTranslation('agent-chat');
    const cell = useContext(GalleryContext);
    const { attachment, alt } = node.props;
    const caption = uiNodeLabel(node);
    const name = alt ?? (caption === '' ? t('blocks.image.label') : caption);

    return (
        <figure className={cell ? 'flex min-w-0 flex-col gap-1' : 'flex flex-col items-start gap-1.5'}>
            {attachment === undefined ? (
                <ImageThumb source={{ url: null, failure: t('blocks.image.unavailable') }} alt={name} aspect={cell ? CELL_ASPECT : undefined} />
            ) : (
                <AttachedImage scopeId={context.scopeId} chatId={context.chatId} attachmentId={attachment} alt={name} cell={cell} unnamed={caption === ''} />
            )}
            {caption !== '' && <figcaption className="text-2xs wrap-anywhere text-text-muted">{children}</figcaption>}
            {cell && caption === '' && attachment === undefined && (
                <figcaption className="text-xs wrap-anywhere text-text-faint">{alt ?? t('blocks.image.unavailable')}</figcaption>
            )}
        </figure>
    );
}

/*
 * Three columns, two in a narrow block or for two or four images; the container decides, not the window, since a
 * chat can be any width.
 */
export function GalleryRenderer({ node, children }: UiRendererProps<UiProps<'Gallery'>>) {
    const { t } = useTranslation('agent-chat');
    const count = uiChildrenOf(node, 'Image').length;

    return (
        <GalleryContext value>
            <div role="group" aria-label={t('blocks.gallery.label', { count })} className="@container">
                <div className={clsx('chat-ui-nodes grid grid-cols-2 gap-2', count !== 2 && count !== 4 && '@min-[420px]:grid-cols-3')}>
                    <ImageGroup>{children}</ImageGroup>
                </div>
            </div>
        </GalleryContext>
    );
}

// The shape of the frame until the first picture reports its own.
const COMPARE_ASPECT = 4 / 3;

/* The tallest a comparison stands, in pixels: `max-h-96`. */
const COMPARE_MAX_HEIGHT = 384;

/*
 * Two attachments in one frame, shaped like the first. The split is only this renderer's state. With one
 * attachment gone the other stands alone with the reason; with both gone the thumbnail says why.
 */
export function CompareRenderer({ node, children, context }: UiRendererProps<UiProps<'Compare'>>) {
    const { t } = useTranslation('agent-chat');
    const { before, after } = node.props;
    const beforeLabel = node.props.beforeLabel || t('blocks.compare.before');
    const afterLabel = node.props.afterLabel || t('blocks.compare.after');
    const first = useHostAttachmentUrl(context.scopeId, context.chatId, before);
    const second = useHostAttachmentUrl(context.scopeId, context.chatId, after);
    const [split, setSplit] = useState(0.5);
    const [aspect, setAspect] = useState(COMPARE_ASPECT);
    const caption = uiNodeLabel(node);

    // Each picture is named by its side and by what the whole comparison shows.
    const describe = (side: string): string => (caption === '' ? side : `${side}: ${caption}`);

    const loading = (source: typeof first) => source.url === null && source.failure === null;

    const label = t('blocks.compare.label', { before: beforeLabel, after: afterLabel });
    let body: ReactNode;

    if (loading(first) || loading(second)) {
        body = <ImageThumb source={{ url: null, failure: null }} alt={label} aspect={COMPARE_ASPECT} />;
    } else if (first.url !== null && second.url !== null) {
        body = (
            // The frame keeps the picture's shape inside its tallest height: past it the width follows, so a portrait picture is not letterboxed.
            <div
                className="relative max-h-96 overflow-hidden rounded-lg bg-ui-tile"
                style={{ aspectRatio: aspect, width: `min(100%, ${COMPARE_MAX_HEIGHT * aspect}px)` }}
            >
                <Wipe
                    value={split}
                    onValueChange={setSplit}
                    label={label}
                    before={
                        <DisplayImage
                            src={first.url}
                            alt={describe(beforeLabel)}
                            draggable={false}
                            className="size-full object-contain select-none"
                            onLoad={(event) => {
                                const { naturalWidth, naturalHeight } = event.currentTarget;

                                if (naturalWidth > 0 && naturalHeight > 0) {
                                    setAspect(naturalWidth / naturalHeight);
                                }
                            }}
                        />
                    }
                    after={<DisplayImage src={second.url} alt={describe(afterLabel)} draggable={false} className="size-full object-contain select-none" />}
                />
                <CompareChip side="left" label={beforeLabel} />
                <CompareChip side="right" label={afterLabel} />
            </div>
        );
    } else if (first.url === null && second.url === null) {
        body = <ImageThumb source={first} alt={label} aspect={COMPARE_ASPECT} />;
    } else {
        const shown = first.url !== null ? { source: first, name: describe(beforeLabel) } : { source: second, name: describe(afterLabel) };

        body = (
            <>
                <ImageThumb source={shown.source} alt={shown.name} className="max-h-70 max-w-full object-contain" />
                <span className="text-2xs text-text-faint">{t('blocks.compare.missing')}</span>
            </>
        );
    }

    return (
        <figure className="flex w-full flex-col items-start gap-1.5">
            {body}
            {caption !== '' && <figcaption className="text-2xs text-text-muted">{children}</figcaption>}
        </figure>
    );
}

/* A chip on the picture gets a ground of its own, since a pill's alpha ground would vanish over an image. */
function CompareChip({ side, label }: { side: 'left' | 'right'; label: string }) {
    return (
        <span
            className={clsx('pointer-events-none absolute top-2 z-20 max-w-2/5 truncate rounded-md bg-surface-raised', side === 'left' ? 'left-2' : 'right-2')}
        >
            <Pill shape="tag" size="sm" tone="muted">
                {label}
            </Pill>
        </span>
    );
}

/*
 * The host draws the model, since the chat knows no 3D format. The frame has a fixed height in the reply column,
 * so a view that loads late never moves the thread. Without a view of the host, or without the bytes, the model
 * stays a quiet row that names it.
 */
export function ModelRenderer({ node, children, context }: UiRendererProps<UiProps<'Model'>>) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const { attachment, alt } = node.props;
    const source = useHostAttachmentUrl(context.scopeId, context.chatId, attachment);
    const caption = uiNodeLabel(node);
    const label = alt ?? (caption === '' ? t('blocks.model.label') : caption);
    const View = host.ModelView;
    let body: ReactNode;

    if (View !== undefined && source.url !== null) {
        body = (
            <div role="group" aria-label={label} className="relative h-80 w-full overflow-hidden bg-ui-tile">
                <ErrorBoundary label={t('blocks.model.crashed')} resetKeys={[attachment, source.url]} compact>
                    <View
                        scopeId={context.scopeId}
                        chatId={context.chatId}
                        attachmentId={attachment}
                        url={source.url}
                        label={label}
                        alt={alt}
                        caption={caption}
                    />
                </ErrorBoundary>
            </div>
        );
    } else if (View !== undefined && source.failure === null) {
        body = <div aria-busy="true" aria-label={label} className="h-80 w-full bg-ui-tile" />;
    } else {
        body = (
            <div className="flex w-full min-w-0 items-center gap-2.5 px-3.5 py-3">
                <Icon icon={Box} size={14} className="shrink-0 text-text-muted" />
                <span className="min-w-0 truncate text-text">{alt ?? attachment}</span>
                <span className="ml-auto shrink-0 text-text-faint">{source.failure === null ? t('blocks.model.label') : t('blocks.model.unavailable')}</span>
            </div>
        );
    }

    return (
        <figure className="chat-ui-bleed">
            {body}
            {caption !== '' && <figcaption className="border-t border-border-soft px-3.5 py-2.5 text-2xs text-text-muted">{children}</figcaption>}
        </figure>
    );
}

/* From this many sources on each has a numbered line of its own; fewer stand beside the heading. */
const SOURCE_LINES_FROM = 3;

export function SourcesRenderer({ node, children }: UiRendererProps<UiProps<'Sources'>>) {
    const { t } = useTranslation('agent-chat');
    const headingId = useId();
    const sources = uiChildrenOf(node, 'Source');
    const lined = sources.length >= SOURCE_LINES_FROM;

    return (
        <SourceNumbers value={lined ? new Map(sources.map((source, index) => [source.id, index + 1])) : NO_NUMBERS}>
            <section aria-labelledby={headingId} className={lined ? undefined : 'flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1'}>
                <span id={headingId} className={lined ? 'sr-only' : 'text-text-muted'}>
                    {t('blocks.sources')}
                </span>
                <ol className={clsx('chat-ui-nodes flex min-w-0', lined ? 'flex-col gap-1.5' : 'flex-wrap gap-x-4 gap-y-1')}>{children}</ol>
            </section>
        </SourceNumbers>
    );
}

interface UiSourceCitationProps {
    /* The number of the Source, as its row in the list counts it. */
    number: number;
    title: string;
    /* Absent for a source that cites a host node, which shows its title alone. */
    url?: string;
    /* Shows the Source row the number stands for. Without it the number is no button. */
    onReveal?: () => void;
}

/*
 * A source number in running text. Resting on it or focusing it shows the title and the domain, and
 * a tap reveals the row in the list of sources; only that row opens the address, so nothing loads
 * before a person asks for it.
 */
export function UiSourceCitation({ number, title, url, onReveal }: UiSourceCitationProps) {
    const { t } = useTranslation('agent-chat');

    return (
        <PreviewCard.Root>
            <PreviewCard.Trigger
                delay={300}
                closeDelay={150}
                render={onReveal === undefined ? <span /> : <button type="button" />}
                aria-label={onReveal === undefined ? undefined : t('blocks.citation', { number: formatNumber(number), title })}
                className={clsx(
                    'inline-flex h-4 min-w-4.5 items-center justify-center rounded-sm bg-text/7 px-1 align-[1px] text-2xs leading-4 text-text-muted tabular-nums',
                    onReveal !== undefined && 'cursor-pointer hover:bg-text/12 hover:text-text'
                )}
                onClick={onReveal}
            >
                {formatNumber(number)}
            </PreviewCard.Trigger>
            <PreviewCard.Popup side="top" align="center" sideOffset={4} className="flex max-w-72 flex-col px-2.5 py-1.5 text-xs">
                <span className="line-clamp-2 text-text">{title}</span>
                {url !== undefined && <span className="truncate text-text-faint">{uiUrlDomain(url)}</span>}
            </PreviewCard.Popup>
        </PreviewCard.Root>
    );
}

/* Where a Source points and how its row reads: an address by its domain, a host node by what the host calls it. */
function sourceFace(props: UiProps<'Source'>, context: UiRendererProps<UiProps<'Source'>>['context']) {
    const { title, url, node } = props;

    if (url !== undefined) {
        const { openUrl } = context;

        return { title, detail: uiUrlDomain(url), whole: url, open: openUrl === undefined ? undefined : () => openUrl(url) };
    }

    const target = { type: 'Node' as const, id: node ?? '' };
    const link = context.link?.(target);
    const { openLink } = context;

    return {
        title: link?.label ?? title,
        detail: link?.detail,
        whole: link?.detail,
        open: link?.state === 'chip' && openLink !== undefined ? () => openLink(target) : undefined
    };
}

const SOURCE_LINE = 'flex max-w-full min-w-0 items-baseline gap-2.5';

/*
 * Opens through the host and loads nothing before, not even an icon. The row itself takes focus
 * when a citation reveals it, apart from the button that opens it.
 */
export function SourceRenderer({ node, context }: UiRendererProps<UiProps<'Source'>>) {
    const number = useContext(SourceNumbers).get(node.id);
    const { title, detail, whole, open } = sourceFace(node.props, context);
    const [measureDomain, domainCut] = useTruncated<HTMLSpanElement>();

    const face = (
        <>
            {number !== undefined && (
                <span aria-hidden className="min-w-4 shrink-0 text-right text-text-muted tabular-nums">
                    {formatNumber(number)}
                </span>
            )}
            <span
                className={clsx(
                    'min-w-0 wrap-anywhere text-text',
                    open !== undefined && 'underline decoration-border-strong underline-offset-3 group-hover/source:decoration-current'
                )}
            >
                {title}
            </span>
            {detail !== undefined && (
                <span ref={measureDomain} className="min-w-0 shrink-4 truncate text-2xs text-text-muted">
                    {detail}
                </span>
            )}
        </>
    );

    return (
        <li data-ui-source={node.id} tabIndex={-1} className="chat-ui-source min-w-0 scroll-my-2 rounded-md">
            {/* The title wraps and the domain may be cut short, so the tooltip says both whole; a row that opens nothing takes focus only while it cuts. */}
            <Tooltip
                label={
                    <>
                        <span className="block">{title}</span>
                        {whole !== undefined && <span className="block text-text-muted">{whole}</span>}
                    </>
                }
            >
                {open === undefined ? (
                    <span tabIndex={domainCut ? 0 : undefined} className={SOURCE_LINE}>
                        {face}
                    </span>
                ) : (
                    <button type="button" className={clsx(SOURCE_LINE, 'group/source rounded-sm text-left')} onClick={open}>
                        {face}
                    </button>
                )}
            </Tooltip>
        </li>
    );
}
