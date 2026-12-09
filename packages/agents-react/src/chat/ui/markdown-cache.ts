import type { ReactElement } from 'react';
import ReactMarkdown, { type Options } from 'react-markdown';

// What the cache may hold, counted in the characters of its keys, which hold the text. A parsed tree
// takes some tens of bytes per character, so this keeps it to a few tens of megabytes.
const MAX_CHARACTERS = 500_000;
const MAX_ENTRIES = 1000;

interface Variant {
    name: string;
    id: number;
    entries: number;
}

interface Parsed {
    element: ReactElement;
    variant: Variant;
}

// A variant can run to thousands of characters (every name a `#` may stand for), so it is kept once and
// a key holds its number: the cache then counts the texts it parsed and not the names they were read under.
const variants = new Map<string, Variant>();
const parsed = new Map<string, Parsed>();
let characters = 0;
let nextVariant = 0;

function keyOf(variant: Variant, text: string): string {
    return `${variant.id}\u0000${text}`;
}

function remember(variant: Variant, text: string, element: ReactElement): void {
    const key = keyOf(variant, text);

    variants.set(variant.name, variant);
    parsed.set(key, { element, variant });
    variant.entries += 1;
    characters += key.length;

    for (const [oldest, { variant: held }] of parsed) {
        if (characters <= MAX_CHARACTERS && parsed.size <= MAX_ENTRIES) {
            break;
        }

        parsed.delete(oldest);
        characters -= oldest.length;
        held.entries -= 1;

        if (held.entries === 0) {
            variants.delete(held.name);
        }
    }
}

/*
 * Markdown drawn as react-markdown draws it, parsed once for a text a thread showed before, so a
 * thread that mounts again (another chat in the same place, and back) parses none of it. `variant`
 * names everything of `options` besides the text (plugins, their options, components); null leaves
 * the cache out, for text that is still growing. react-markdown's own `Markdown` uses no hooks, so it
 * is called as the function it is, and a parsed tree is the same elements wherever it is drawn: its
 * components read their context when they render.
 */
export function parseMarkdown(variant: string | null, options: Options): ReactElement {
    if (variant === null) {
        return ReactMarkdown(options);
    }

    const text = options.children ?? '';
    const held = variants.get(variant);

    if (held !== undefined) {
        const key = keyOf(held, text);
        const known = parsed.get(key);

        if (known !== undefined) {
            // Taken out and put back, so the Map's order stays the order of last use.
            parsed.delete(key);
            parsed.set(key, known);

            return known.element;
        }
    }

    const element = ReactMarkdown(options);
    remember(held ?? { name: variant, id: nextVariant++, entries: 0 }, text, element);

    return element;
}

/* Empties the cache, for a test that counts parses from a clean start. */
export function forgetParsedMarkdown(): void {
    parsed.clear();
    variants.clear();
    characters = 0;
}
