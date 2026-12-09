import { IconButton, ScrollArea } from '@adecore/ui';
import { Code, Workflow } from 'lucide-react';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostCodeMode } from '../../host/host-hooks';
import { CodeStreamingContext } from './code-streaming';
import { CodeBlock } from './CodeBlock';
import { DIAGRAM_TOKENS, GROUND_TOKEN, renderOptions, svgDataUrl, themedSvg, type DiagramFont } from './mermaid';
import { watchTheme } from './theme-watch';

interface LaidOut {
    svg: string;
    width: number;
    height: number;
}

type Drawing = { state: 'drawing' } | { state: 'drawn'; image: LaidOut } | { state: 'failed' };

const MAX_ENTRIES = 64;
const layoutCache = new Map<string, LaidOut>();

let probeCanvas: HTMLCanvasElement | null = null;

function fontKeyOf(font: DiagramFont): string {
    return `${font.family}\0${font.mono}\0${font.size}`;
}

function layoutKey(source: string, font: DiagramFont): string {
    return `${fontKeyOf(font)}\0${source}`;
}

function cachedLayout(source: string, font: DiagramFont): LaidOut | undefined {
    const key = layoutKey(source, font);
    const known = layoutCache.get(key);

    if (known !== undefined) {
        // Touched entries move to the end, so the oldest falls out first.
        layoutCache.delete(key);
        layoutCache.set(key, known);
    }

    return known;
}

function rememberLayout(source: string, font: DiagramFont, image: LaidOut): void {
    const key = layoutKey(source, font);
    layoutCache.delete(key);
    layoutCache.set(key, image);

    if (layoutCache.size > MAX_ENTRIES) {
        layoutCache.delete(layoutCache.keys().next().value!);
    }
}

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

    return { colors, font };
}

interface DocumentTheme {
    listeners: Set<() => void>;
    stop: (() => void) | null;
    revision: number;
    cachedKey: string | null;
    cachedLook: DiagramLook | null;
}

const documentThemes = new WeakMap<Document, DocumentTheme>();

function themeEntry(owner: Document): DocumentTheme {
    let entry = documentThemes.get(owner);

    if (entry === undefined) {
        entry = { listeners: new Set(), stop: null, revision: 0, cachedKey: null, cachedLook: null };
        documentThemes.set(owner, entry);
    }

    return entry;
}

function themeCacheKey(owner: Document, dark: boolean, revision: number): string {
    const root = owner.documentElement;
    const body = owner.body;

    return [
        String(revision),
        dark ? '1' : '0',
        root?.getAttribute('data-theme') ?? '',
        root?.getAttribute('class') ?? '',
        root?.getAttribute('style') ?? '',
        root?.style?.cssText ?? '',
        body?.getAttribute('data-theme') ?? '',
        body?.getAttribute('class') ?? '',
        body?.getAttribute('style') ?? '',
        body?.style?.cssText ?? ''
    ].join('\0');
}

function readLook(element: HTMLElement, dark: boolean): DiagramLook {
    const owner = element.ownerDocument;
    const entry = themeEntry(owner);
    const key = themeCacheKey(owner, dark, entry.revision);

    if (entry.cachedLook !== null && entry.cachedKey === key) {
        return entry.cachedLook;
    }

    const look = diagramLook(element);
    entry.cachedKey = key;
    entry.cachedLook = look;

    return look;
}

function initialLook(dark: boolean): DiagramLook | null {
    if (typeof document === 'undefined') {
        return null;
    }

    const entry = documentThemes.get(document);

    if (entry === undefined || entry.cachedLook === null) {
        return null;
    }

    return entry.cachedKey === themeCacheKey(document, dark, entry.revision) ? entry.cachedLook : null;
}

function initialDrawing(code: string, streaming: boolean, look: DiagramLook | null): Drawing {
    if (streaming || look === null) {
        return { state: 'drawing' };
    }

    const cached = cachedLayout(code, look.font);

    return cached === undefined ? { state: 'drawing' } : { state: 'drawn', image: cached };
}

function subscribeTheme(owner: Document, changed: () => void): () => void {
    const entry = themeEntry(owner);
    entry.listeners.add(changed);

    entry.stop ??= watchTheme(owner, () => {
        entry.revision += 1;

        for (const listener of [...entry.listeners]) {
            listener();
        }
    });

    return () => {
        entry.listeners.delete(changed);

        if (entry.listeners.size === 0 && entry.stop !== null) {
            entry.stop();
            entry.stop = null;
        }
    };
}

/* Keeps the look on screen when nothing of it changed, so a change of the root that leaves every color alone draws nothing again. */
function keepingSame(next: DiagramLook) {
    return (current: DiagramLook | null) => (current === next || (current !== null && JSON.stringify(current) === JSON.stringify(next)) ? current : next);
}

async function layOut(id: string, source: string, font: DiagramFont): Promise<LaidOut> {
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
    const dark = useHostCodeMode() === 'dark';
    const id = `mermaid-${useId().replace(/[^\w-]/g, '')}`;
    const frame = useRef<HTMLDivElement>(null);
    const [source, setSource] = useState(false);
    const [look, setLook] = useState<DiagramLook | null>(() => initialLook(dark));
    const [drawing, setDrawing] = useState<Drawing>(() => initialDrawing(code, streaming, look));

    // An app may change its colors without turning light or dark, which only the root of the page tells.
    useEffect(() => {
        const element = frame.current;

        if (element === null) {
            return;
        }

        const refresh = (): void => setLook(keepingSame(readLook(element, dark)));
        refresh();

        return subscribeTheme(element.ownerDocument, refresh);
    }, [dark]);

    const fontFamily = look?.font.family;
    const fontMono = look?.font.mono;
    const fontSize = look?.font.size;
    const cached =
        !streaming && fontFamily !== undefined && fontMono !== undefined && fontSize !== undefined
            ? cachedLayout(code, { family: fontFamily, mono: fontMono, size: fontSize })
            : undefined;

    useEffect(() => {
        if (streaming || fontFamily === undefined || fontMono === undefined || fontSize === undefined || cached !== undefined) {
            return;
        }

        const font: DiagramFont = { family: fontFamily, mono: fontMono, size: fontSize };
        let cancelled = false;

        // A diagram already drawn stays until the next one is there, so it does not blink.
        layOut(id, code, font).then(
            (image) => {
                rememberLayout(code, font, image);

                if (!cancelled) {
                    setDrawing({ state: 'drawn', image });
                }
            },
            () => !cancelled && setDrawing({ state: 'failed' })
        );

        return () => {
            cancelled = true;
        };
    }, [cached, code, fontFamily, fontMono, fontSize, id, streaming]);

    const resolved: Drawing = cached === undefined ? drawing : { state: 'drawn', image: cached };
    const image = resolved.state === 'drawn' && look !== null ? { ...resolved.image, svg: themedSvg(resolved.image.svg, look.colors) } : null;
    const showsDiagram = !streaming && !source && resolved.state !== 'failed';

    const toggle =
        streaming || resolved.state === 'failed' ? undefined : (
            <IconButton
                icon={source ? Workflow : Code}
                size="sm"
                label={source ? t('code.mermaid.showDiagram') : t('code.mermaid.showSource')}
                onClick={() => setSource((shown) => !shown)}
            />
        );

    return (
        // One tree in every state, so the code block keeps the lines it has when the fence closes.
        <div ref={frame}>
            <CodeBlock
                code={code}
                lang="mermaid"
                actions={toggle}
                view={
                    showsDiagram ? (
                        <ScrollArea axis="x" viewportClassName="p-3" aria-busy={image === null || undefined}>
                            {image !== null && (
                                <img
                                    src={svgDataUrl(image.svg)}
                                    width={image.width}
                                    height={image.height}
                                    alt={t('code.mermaid.diagram')}
                                    className="m-0 max-w-none"
                                    draggable={false}
                                />
                            )}
                        </ScrollArea>
                    ) : undefined
                }
            />
            {resolved.state === 'failed' && <p className="m-0 mt-1 text-xs text-text-faint">{t('code.mermaid.failed')}</p>}
        </div>
    );
}
