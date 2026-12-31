import { createFileTreeIconResolver, type FileTreeIconConfig } from '@pierre/trees';
import { SETI_BY_FILE_EXTENSION, SETI_BY_FILE_NAME, SETI_BY_FILE_NAME_CONTAINS, SETI_DEFAULT_SYMBOL, SETI_SPRITE_SHEET } from './seti-icons.ts';

const SPRITE_ELEMENT_ID = 'adecore-ui-file-icon-sprite';

/* Seti knows far more file types than the tree's own sets. The tree colors only those, so every symbol
   carries its hue in its id and the sprite brings the rules that color it. */
export const FILE_TREE_ICONS: FileTreeIconConfig = {
    set: 'none',
    spriteSheet: SETI_SPRITE_SHEET,
    remap: { 'file-tree-icon-file': SETI_DEFAULT_SYMBOL },
    byFileName: SETI_BY_FILE_NAME,
    byFileExtension: SETI_BY_FILE_EXTENSION,
    // Seti knows `.env` by its extension, which `.env.local` and `.env.example` have lost to their suffix.
    byFileNameContains: { ...SETI_BY_FILE_NAME_CONTAINS, '.env.': 'seti-gray-config' }
};

let resolver: ReturnType<typeof createFileTreeIconResolver> | null = null;

/* Built on the first icon rather than on import, so a bundle that never draws one never builds it. */
const resolveIcon: ReturnType<typeof createFileTreeIconResolver>['resolveIcon'] = (...args) => {
    resolver ??= createFileTreeIconResolver(FILE_TREE_ICONS);

    return resolver.resolveIcon(...args);
};

/*
 * The id of a `<symbol>` in the sprite `mountFileIconSprite` puts in the document. A directory gets the
 * generic file icon: the tree marks a folder with its chevron, not a glyph.
 */
export function fileIconFor(path: string): string {
    return resolveIcon('file-tree-icon-file', path).name;
}

let override: ((path: string) => string | null) | null = null;
let overrideVersion = 0;
const overrideListeners = new Set<() => void>();

/* What an app knows better about a file's icon: the address of an svg, or null for the icon this set has. */
export function setFileIconOverride(next: ((path: string) => string | null) | null): void {
    override = next;
    overrideVersion++;
    overrideListeners.forEach((listener) => listener());
}

export function subscribeFileIconOverride(onChange: () => void): () => void {
    overrideListeners.add(onChange);

    return () => {
        overrideListeners.delete(onChange);
    };
}

/* A mounted icon reads this so it draws again once the override changes. */
export function fileIconOverrideVersion(): number {
    return overrideVersion;
}

export function fileIconOverrideFor(path: string): string | null {
    return override?.(path) ?? null;
}

/* The tree carries the sprite into its own shadow root, out of reach of anything that draws an
   icon next to it, so the document gets a copy of the same sheet to point `<use>` at. */

export function mountFileIconSprite(): void {
    if (document.getElementById(SPRITE_ELEMENT_ID) !== null) {
        return;
    }

    const holder = document.createElement('div');
    holder.innerHTML = SETI_SPRITE_SHEET;
    const sprite = holder.firstElementChild;

    if (sprite === null) {
        return;
    }

    sprite.id = SPRITE_ELEMENT_ID;
    // `<use>` draws from it all the same, and its thousands of elements stay out of every style pass over the page.
    sprite.setAttribute('style', 'display: none');
    (document.body ?? document.documentElement).append(sprite);
}
