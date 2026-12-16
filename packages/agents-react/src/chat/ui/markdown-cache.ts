import { toJsxRuntime, type Components as JsxComponents } from 'hast-util-to-jsx-runtime';
import type { ReactElement } from 'react';
import { defaultUrlTransform, type Components, type Options, type UrlTransform } from 'react-markdown';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified, type PluggableList } from 'unified';
import type { ChipOptions } from './rehype-chips';

// Only the ordered attachment ids describe the bindings of the pictures and of the other files. The
// URL and which one is highlighted are live values the chip reads from its message when React draws it.
export function messageVariant(chips: ChipOptions, imageIds?: readonly string[], fileIds?: readonly string[]): string {
    return `message\u0003${JSON.stringify({ ...chips, imageIds, fileIds })}`;
}

// What the cache may hold, counted in the characters of its keys, which hold the text. A parsed tree
// takes some tens of bytes per character, so this keeps it to a few tens of megabytes.
const MAX_CHARACTERS = 500_000;
const MAX_ENTRIES = 1000;

const REMARK_REHYPE_OPTIONS = { allowDangerousHtml: true } as const;
const EMPTY_PLUGINS: PluggableList = [];

// The table of html-url-attributes, which react-markdown reads, turned around: an element without a
// URL attribute, such as a fading word, is passed over at one lookup. A test holds it to that package.
const URL_ATTRIBUTES_BY_TAG = new Map<string, readonly string[]>([
    ['a', ['href', 'ping']],
    ['area', ['href', 'ping']],
    ['audio', ['src']],
    ['base', ['href']],
    ['blockquote', ['cite']],
    ['button', ['formAction']],
    ['del', ['cite']],
    ['embed', ['src']],
    ['form', ['action']],
    ['html', ['manifest']],
    ['iframe', ['src']],
    ['img', ['src']],
    ['input', ['formAction', 'src']],
    ['ins', ['cite']],
    ['link', ['href']],
    ['menuitem', ['icon']],
    ['object', ['data']],
    ['q', ['cite']],
    ['script', ['src']],
    ['source', ['src']],
    ['track', ['src']],
    ['video', ['poster', 'src']]
]);

interface HastText {
    type: 'text';
    value: string;
}

interface HastRaw {
    type: 'raw';
    value?: string;
}

interface HastElement {
    type: 'element';
    tagName: string;
    properties?: Record<string, unknown>;
    children: HastNode[];
}

type HastNode = HastText | HastRaw | HastElement | { type: string; value?: string; children?: HastNode[] };

interface HastParent {
    children: HastNode[];
}

// Only the options drawn here; one left out (`allowedElements`, say) would be ignored without a word.
export type ParseMarkdownOptions = Pick<Options, 'children' | 'remarkPlugins' | 'rehypePlugins' | 'skipHtml' | 'urlTransform'> & {
    components?: Components | (Components & Record<string, unknown>) | null;
};

type MarkdownProcessor = ReturnType<typeof buildProcessor>;

interface ProcessorTrie {
    children: WeakMap<object, ProcessorTrie>;
    base?: MarkdownProcessor;
    rehype?: ProcessorTrie;
    processor?: MarkdownProcessor;
}

interface Variant {
    name: string;
    id: number;
    entries: number;
}

interface Parsed {
    element: ReactElement;
    variant: Variant;
}

const processorRoot: ProcessorTrie = { children: new WeakMap() };

// A variant can run to thousands of characters (every name a `#` may stand for), so it is kept once and
// a key holds its number: the cache then counts the texts it parsed and not the names they were read under.
const variants = new Map<string, Variant>();
const parsed = new Map<string, Parsed>();
let characters = 0;
let nextVariant = 0;

function isFunctionList(plugins: PluggableList): boolean {
    for (const plugin of plugins) {
        if (typeof plugin !== 'function') {
            return false;
        }
    }

    return true;
}

function walkTrie(root: ProcessorTrie, plugins: PluggableList): ProcessorTrie {
    let node = root;

    for (const plugin of plugins) {
        const key = plugin as object;
        let next = node.children.get(key);

        if (next === undefined) {
            next = { children: new WeakMap() };
            node.children.set(key, next);
        }

        node = next;
    }

    return node;
}

function buildProcessor(remarkPlugins: PluggableList, rehypePlugins: PluggableList) {
    const processor = unified().use(remarkParse).use(remarkPlugins).use(remarkRehype, REMARK_REHYPE_OPTIONS);

    if (rehypePlugins.length > 0) {
        processor.use(rehypePlugins);
    }

    return processor.freeze();
}

function resolveProcessor(remarkPlugins: PluggableList, rehypePlugins: PluggableList): { processor: MarkdownProcessor; extraRehype: PluggableList | null } {
    if (!isFunctionList(remarkPlugins)) {
        return { processor: buildProcessor(remarkPlugins, rehypePlugins), extraRehype: null };
    }

    const remarkNode = walkTrie(processorRoot, remarkPlugins);

    if (rehypePlugins.length === 0) {
        remarkNode.base ??= buildProcessor(remarkPlugins, EMPTY_PLUGINS);

        return { processor: remarkNode.base, extraRehype: null };
    }

    if (isFunctionList(rehypePlugins)) {
        remarkNode.rehype ??= { children: new WeakMap() };
        const leaf = walkTrie(remarkNode.rehype, rehypePlugins);
        leaf.processor ??= buildProcessor(remarkPlugins, rehypePlugins);

        return { processor: leaf.processor, extraRehype: null };
    }

    // Dynamic rehype plugin options (such as per-thread reference chips) still reuse the frozen remark + remark-rehype stage.
    remarkNode.base ??= buildProcessor(remarkPlugins, EMPTY_PLUGINS);

    return { processor: remarkNode.base, extraRehype: rehypePlugins };
}

function sanitizeTree(parent: HastParent, skipHtml: boolean, urlTransform: UrlTransform): void {
    const children = parent.children;

    for (let index = 0; index < children.length; index++) {
        const child = children[index]!;

        if (child.type === 'raw') {
            if (skipHtml) {
                children.splice(index, 1);
                index -= 1;
            } else {
                children[index] = { type: 'text', value: child.value ?? '' };
            }

            continue;
        }

        if (child.type !== 'element') {
            continue;
        }

        const element = child as HastElement;
        const properties = element.properties;

        if (properties !== undefined) {
            const attributes = URL_ATTRIBUTES_BY_TAG.get(element.tagName);

            if (attributes !== undefined) {
                for (const attribute of attributes) {
                    if (Object.hasOwn(properties, attribute)) {
                        properties[attribute] = urlTransform(String(properties[attribute] || ''), attribute, element as never);
                    }
                }
            }

            if (Object.hasOwn(properties, 'itemId')) {
                properties.itemId = urlTransform(String(properties.itemId || ''), 'itemId', element as never);
            }
        }

        if (element.children.length > 0) {
            sanitizeTree(element, skipHtml, urlTransform);
        }
    }
}

function renderMarkdown(options: ParseMarkdownOptions): ReactElement {
    const text = options.children ?? '';
    const remarkPlugins = options.remarkPlugins ?? EMPTY_PLUGINS;
    const rehypePlugins = options.rehypePlugins ?? EMPTY_PLUGINS;
    const { processor, extraRehype } = resolveProcessor(remarkPlugins, rehypePlugins);
    type JsxTree = Parameters<typeof toJsxRuntime>[0];
    let tree = processor.runSync(processor.parse(text), text) as JsxTree;

    if (extraRehype !== null) {
        tree = unified().use(extraRehype).runSync(tree, text) as JsxTree;
    }

    if ('children' in tree && Array.isArray(tree.children)) {
        sanitizeTree(tree as unknown as HastParent, Boolean(options.skipHtml), options.urlTransform ?? defaultUrlTransform);
    }

    return toJsxRuntime(tree, {
        Fragment,
        components: (options.components ?? undefined) as JsxComponents | undefined,
        ignoreInvalidStyle: true,
        jsx,
        jsxs,
        passKeys: true,
        passNode: true
    });
}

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
 * the cache out, for text that is still growing. A parsed tree is the same elements wherever it is
 * drawn: its components read their context when they render.
 */
export function parseMarkdown(variant: string | null, options: ParseMarkdownOptions): ReactElement {
    if (variant === null) {
        return renderMarkdown(options);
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

    const element = renderMarkdown(options);
    remember(held ?? { name: variant, id: nextVariant++, entries: 0 }, text, element);

    return element;
}

/* Empties the cache, for a test that counts parses from a clean start. */
export function forgetParsedMarkdown(): void {
    parsed.clear();
    variants.clear();
    characters = 0;
}
