import { editRegions } from './edit-regions.ts';
import type { EditSource } from './edit-source.ts';
import { vueRegionAt } from './languages.ts';
import { hasJsx } from './markup-regions.ts';
import type { TypingContext } from './typing-state.ts';

export type TextPlaceKind = 'code' | 'comment' | 'string';

export interface TextPlace {
    /* The language the offset is written in, with embedded regions resolved: `typescript` in `<script lang="ts">` of a Vue file, `css` in `<style>`, `html` in PHP markup. */
    readonly language: string;
    readonly kind: TextPlaceKind;
}

const SCAN_LIMIT = 2_000_000;
const VUE_TAG = /^<\/?(?:template|script|style)\b/;
/* A tag up to its `>`, which a quoted attribute may hold as well. */
const OPEN_TAG = /^<(?:[^>"']|"[^"]*"|'[^']*')*/;

function kindOf(context: TypingContext): TextPlaceKind {
    switch (context.mode) {
        case 'line-comment':
        case 'block-comment':
        case 'html-comment':
            return 'comment';

        case 'quote':
        case 'template':
        case 'heredoc':
        case 'regex':
            return 'string';

        case 'html':
            if (context.markup === 'comment') {
                return 'comment';
            }

            return context.markup === 'value' ? 'string' : 'code';

        default:
            return 'code';
    }
}

/* The language of a `<script>` or `<style>` of a Vue file, read from the `lang` attribute of the tag that opened the region. */
function vueRegionLanguage(source: EditSource, line: number, region: 'script' | 'style'): string {
    for (let index = line; index >= 0; index--) {
        const opening = source.line(index);

        if (!opening.text.startsWith(`<${region}`)) {
            continue;
        }

        const tag = OPEN_TAG.exec(source.slice(opening.start, source.line(line).end))![0];
        const lang = /\blang\s*=\s*["']?([\w-]+)/.exec(tag)?.[1]?.toLowerCase();

        if (region === 'style') {
            return lang === 'scss' || lang === 'less' ? lang : 'css';
        }

        return lang === 'ts' || lang === 'tsx' ? 'typescript' : 'javascript';
    }

    return region === 'style' ? 'css' : 'javascript';
}

function vueLanguage(source: EditSource, offset: number): string {
    const line = source.lineAt(offset);
    const region = VUE_TAG.test(source.line(line).text) ? null : vueRegionAt((index) => source.line(index).text, line);

    return region === 'script' || region === 'style' ? vueRegionLanguage(source, line, region) : 'html';
}

/* Whether a `<script>` or `<style>` element is open at the offset in a plain markup document. */
function markupLanguage(source: EditSource, offset: number): string {
    const text = source.slice(0, offset);
    const pattern = /<!--[^]*?(?:-->|$)|<(\/)?(script|style)\b[^>]*?(\/)?>/gi;
    let open: string | null = null;

    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        if (match[2] !== undefined) {
            open = match[1] === undefined && match[3] === undefined ? match[2].toLowerCase() : null;
        } else if (open !== null) {
            // Inside a script or a style the opener of a comment is text, so its closing tag still counts.
            pattern.lastIndex = match.index + 4;
        }
    }

    if (open === null) {
        return 'html';
    }

    return open === 'script' ? 'javascript' : 'css';
}

function phpLanguage(context: TypingContext): string {
    if (context.embedded === 'javascript') {
        return 'javascript';
    }

    if (context.mode !== 'html') {
        return 'php';
    }

    return context.markup === 'raw' && context.element === 'style' ? 'css' : 'html';
}

export function placeAt(source: EditSource, offset: number, language: string): TextPlace {
    const id = language.toLowerCase();

    if (source.line(source.lineCount - 1).end > SCAN_LIMIT) {
        return { language, kind: 'code' };
    }

    const context = source.context(offset);
    const kind = kindOf(context);

    if (id === 'php') {
        return { language: phpLanguage(context), kind };
    }

    if (id === 'vue') {
        return { language: vueLanguage(source, offset), kind };
    }

    if (id === 'html' || id === 'xhtml') {
        return { language: markupLanguage(source, offset), kind };
    }

    if (hasJsx(id) && editRegions(source, id)(source.lineAt(offset), offset) === 'jsx') {
        return { language: 'html', kind };
    }

    return { language, kind };
}
