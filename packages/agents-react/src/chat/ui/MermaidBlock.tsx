import { copyText, ErrorBoundary, IconButton, ScrollArea } from '@adecore/ui';
import { Code, Image as ImageGlyph, Workflow } from 'lucide-react';
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostCodeMode } from '../../host/host-hooks';
import { threadMenuActions } from '../logic/thread-menu-actions';
import { CodeStreamingContext } from './code-streaming';
import { CodeBlock } from './CodeBlock';
import {
    DIAGRAM_TOKENS,
    GROUND_TOKEN,
    groundedSvg,
    knownLayout,
    layoutKey,
    rememberLayout,
    renderOptions,
    svgDataUrl,
    themedSvg,
    type DiagramFont,
    type DiagramLayout
} from './mermaid';
import { watchTheme } from './theme-watch';
import { useCopyImage } from './use-copy-image';

/* `key` is the source and font a drawing or a failure is of, which the block may have moved on from. */
type Drawing = { state: 'drawing' } | { state: 'drawn'; key: string; image: DiagramLayout } | { state: 'failed'; key: string };

/*
 * What a page that waits on the diagram reads from `data-diagram-state`: `pending` until the source and font it
 * shows now are laid out and its image loaded, also while an older drawing stays on screen, then `ready` or `failed`.
 */
type DiagramState = 'pending' | 'ready' | 'failed';

/* Which image the `<img>` loaded or could not load, so a new image is pending again. */
type ImageLoad = { src: string; state: 'ready' | 'failed' };

function layoutState(drawing: Drawing, key: string | null): DiagramState {
    if (key === null || drawing.state === 'drawing' || drawing.key !== key) {
        return 'pending';
    }

    return drawing.state === 'drawn' ? 'ready' : 'failed';
}

function imageState(load: ImageLoad | null, src: string | null): DiagramState {
    return src !== null && load?.src === src ? load.state : 'pending';
}

let probeCanvas: HTMLCanvasElement | null = null;

/* A token as an opaque `#rrggbb` over `ground`, so a border with an alpha mixes with the ground and not with what is under the image. */
function resolveColor(style: CSSStyleDeclaration, token: string, ground: string): string {
    const value = style.getPropertyValue(token).trim();

    if (value === '') {
        return ground;
    }

    if (probeCanvas === null) {
        probeCanvas = document.createElement('canvas');
        probeCanvas.width = 1;
        probeCanvas.height = 1;
    }

    const context = probeCanvas.getContext('2d', { willReadFrequently: true });

    if (context === null) {
        return ground;
    }

    context.fillStyle = ground;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;

    return `#${[red, green, blue].map((channel) => channel!.toString(16).padStart(2, '0')).join('')}`;
}

interface DiagramLook {
    ground: string;
    colors: Record<string, string>;
    font: DiagramFont;
}

function diagramLook(element: HTMLElement): DiagramLook {
    const style = getComputedStyle(element);
    const ground = resolveColor(style, GROUND_TOKEN, '#808080');

    const colors = Object.fromEntries(
        Object.entries(DIAGRAM_TOKENS).map(([name, token]) => [name, token === GROUND_TOKEN ? ground : resolveColor(style, token, ground)])
    );

    const font = {
        family: style.fontFamily,
        mono: style.getPropertyValue('--font-mono').trim() || 'monospace',
        size: Number.parseFloat(style.fontSize) || 14
    };

    return { ground, colors, font };
}

/* Keeps the look on screen when nothing of it changed, so a change of the root that leaves every color alone draws nothing again. */
function keepingSame(next: DiagramLook) {
    return (current: DiagramLook | null) => (current !== null && JSON.stringify(current) === JSON.stringify(next) ? current : next);
}

async function layOut(id: string, source: string, font: DiagramFont): Promise<DiagramLayout> {
    const { renderAsync } = await import('pele/lazy');
    const { svg, width, height } = await renderAsync(source, renderOptions(font, id));

    return { svg, width: Math.ceil(width), height: Math.ceil(height) };
}

/*
 * A ```mermaid fence, drawn as the diagram once the fence is closed. Pele loads on the first diagram of the
 * page, and then only what a diagram of that kind needs. While the fence grows, and when the text is no diagram
 * Pele can draw, it is the code block it would otherwise be.
 */
export function MermaidBlock({ code }: { code: string }) {
    const { t } = useTranslation('agent-chat');
    const streaming = useContext(CodeStreamingContext);
    const copyImage = useCopyImage();
    const dark = useHostCodeMode() === 'dark';
    const id = `mermaid-${useId().replace(/[^\w-]/g, '')}`;
    const frame = useRef<HTMLDivElement>(null);
    const [source, setSource] = useState(false);
    const [drawing, setDrawing] = useState<Drawing>({ state: 'drawing' });
    const [look, setLook] = useState<DiagramLook | null>(null);
    const [load, setLoad] = useState<ImageLoad | null>(null);

    // Read before the first paint, and from the element itself: a diagram takes the font and the colors of where it stands.
    useLayoutEffect(() => {
        const element = frame.current;

        if (element !== null) {
            setLook(keepingSame(diagramLook(element)));
        }
    }, [dark]);

    // An app may change its colors without turning light or dark, which only the root of the page tells.
    useEffect(() => {
        const element = frame.current;

        if (element === null) {
            return;
        }

        return watchTheme(element.ownerDocument, () => setLook(keepingSame(diagramLook(element))));
    }, []);

    const fontFamily = look?.font.family;
    const fontMono = look?.font.mono;
    const fontSize = look?.font.size;

    // A layout effect, so a diagram laid out before is there on the first paint instead of an empty frame.
    useLayoutEffect(() => {
        if (streaming || fontFamily === undefined || fontMono === undefined || fontSize === undefined) {
            return;
        }

        const font: DiagramFont = { family: fontFamily, mono: fontMono, size: fontSize };
        const key = layoutKey(code, font);
        const known = knownLayout(code, font);

        if (known !== undefined) {
            // oxlint-disable-next-line react/set-state-in-effect
            setDrawing({ state: 'drawn', key, image: known });

            return;
        }

        let canceled = false;

        // A diagram already drawn stays until the next one is there, so it does not blink.
        layOut(id, code, font).then(
            (image) => {
                rememberLayout(code, font, image);

                if (!canceled) {
                    setDrawing({ state: 'drawn', key, image });
                }
            },
            () => !canceled && setDrawing({ state: 'failed', key })
        );

        return () => {
            canceled = true;
        };
    }, [code, fontFamily, fontMono, fontSize, id, streaming]);

    const image = drawing.state === 'drawn' && look !== null ? { ...drawing.image, svg: themedSvg(drawing.image.svg, look.colors) } : null;
    const src = image === null ? null : svgDataUrl(image.svg);
    const copied = image === null || look === null ? null : groundedSvg(image.svg, look.ground);
    const laidOut = layoutState(drawing, streaming || look === null ? null : layoutKey(code, look.font));
    const imageFailed = imageState(load, src) === 'failed';
    // The source stays while the last attempt failed, so a block does not jump to an empty frame; only the note belongs to the current source.
    const showsDiagram = !streaming && !source && drawing.state !== 'failed' && !imageFailed;
    const state = laidOut === 'ready' && (showsDiagram || imageFailed) ? imageState(load, src) : laidOut;

    // The diagram comes back in a new `<img>`, which has to load before the block is ready again.
    const toggleSource = () => {
        setSource((shown) => !shown);
        setLoad(null);
    };

    const toggle =
        streaming || drawing.state === 'failed' || imageFailed ? undefined : (
            <IconButton
                icon={source ? Workflow : Code}
                size="sm"
                label={source ? t('code.mermaid.showDiagram') : t('code.mermaid.showSource')}
                onClick={toggleSource}
            />
        );

    return (
        // One tree in every state, so the code block keeps the lines it has when the fence closes.
        <div ref={frame} data-diagram-state={state} aria-busy={state === 'pending' || undefined}>
            <div
                ref={threadMenuActions([
                    ...(showsDiagram && copied !== null
                        ? [
                              {
                                  id: 'mermaid.copyPng',
                                  group: 'copy' as const,
                                  label: t('code.mermaid.copyPng'),
                                  icon: ImageGlyph,
                                  run: () => void copyImage(svgDataUrl(copied))
                              },
                              {
                                  id: 'mermaid.copySvg',
                                  group: 'copy' as const,
                                  label: t('code.mermaid.copySvg'),
                                  icon: Code,
                                  run: () => void copyText(copied)
                              }
                          ]
                        : []),
                    toggle !== undefined && {
                        id: 'mermaid.source',
                        group: 'view',
                        label: source ? t('code.mermaid.showDiagram') : t('code.mermaid.showSource'),
                        icon: source ? Workflow : Code,
                        run: toggleSource
                    }
                ])}
            >
                <CodeBlock
                    code={code}
                    lang="mermaid"
                    actions={toggle}
                    view={
                        showsDiagram ? (
                            <ScrollArea axis="x" viewportClassName="p-3">
                                {image !== null && src !== null && (
                                    <img
                                        src={src}
                                        width={image.width}
                                        height={image.height}
                                        alt={t('code.mermaid.diagram')}
                                        className="m-0 max-w-none"
                                        draggable={false}
                                        onLoad={() => setLoad({ src, state: 'ready' })}
                                        onError={() => setLoad({ src, state: 'failed' })}
                                    />
                                )}
                            </ScrollArea>
                        ) : undefined
                    }
                />
            </div>
            {state === 'failed' && <p className="m-0 mt-1 text-xs text-text-faint">{t('code.mermaid.failed')}</p>}
        </div>
    );
}

const CRASHED = { 'data-diagram-state': 'failed' } as const;

/* A diagram in a boundary of its own, whose message reads `failed` as a source Pele cannot draw does. */
export function MermaidDiagram({ code }: { code: string }) {
    const { t } = useTranslation('agent-chat');

    return (
        <ErrorBoundary label={t('code.mermaid.crashed')} resetKeys={[code]} compact className="rounded-lg border border-border" fallbackData={CRASHED}>
            <MermaidBlock code={code} />
        </ErrorBoundary>
    );
}
