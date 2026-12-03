import { renderElement } from '@ui-sdk/react/primitive';
import { useInsertionEffect, type ReactElement, type Ref, type RefObject } from 'react';
import { mergeRefs } from './merge-refs.ts';
import type { ChangeDetails, ChangeReason, FocusTarget, PopupAnchor, PopupPlacement, RenderProp, RenderedProps, VirtualAnchor } from './part-props.ts';

/*
 * What every part needs from the engine under it, UI SDK, in the library's own terms. Nothing here is
 * exported from the package: a caller sees only the props, events and attributes in `part-props.ts`.
 */

/*
 * The engine writes its few rules as a `<style>` element unless the page has a `csp-nonce` meta tag
 * without a nonce, which makes them constructed style sheets: a policy without `'unsafe-inline'` blocks
 * the one and never the other. Constructed sheets come after every sheet of the page, so its
 * `@layer ui-sdk` would be declared last and beat the theme and every utility; declaring it at the
 * start of the first sheet the page can read keeps it the weakest layer.
 */
function preferConstructedSheets(doc: Document): void {
    // A document without a head or sheets, such as a test's stand-in, has nothing to style.
    if (doc.head === null || doc.head === undefined || doc.styleSheets === undefined) {
        return;
    }

    if (doc.head.querySelector('meta[property="csp-nonce"]') === null) {
        const meta = doc.createElement('meta');
        meta.setAttribute('property', 'csp-nonce');
        doc.head.prepend(meta);
    }

    for (const sheet of doc.styleSheets) {
        let rules: CSSRuleList;

        try {
            rules = sheet.cssRules;
        } catch {
            // A sheet from another origin cannot be read; the next one can still come first.
            continue;
        }

        try {
            if (!rules[0]?.cssText.startsWith('@layer ui-sdk')) {
                sheet.insertRule('@layer ui-sdk;', 0);
            }
        } catch {
            // A parser that knows no layers, such as a test DOM's, keeps the sheet as it is.
        }

        return;
    }
}

/* Before the engine's own effects, which write its rules the first time a part mounts. */
export function useEngineStyles(): void {
    useInsertionEffect(() => {
        if (typeof document !== 'undefined') {
            preferConstructedSheets(document);
        }
    }, []);
}

/* Every popup goes to the end of the body, as a portal would, so the CSS around its trigger never reaches it. */
export function popupContainer(): HTMLElement | undefined {
    return typeof document === 'undefined' ? undefined : document.body;
}

interface RenderOptions {
    render?: RenderProp<any>;
    ref?: Ref<any> | readonly (Ref<any> | undefined)[];
    defaultTagName?: string;
    props: Record<string, unknown>;
    state?: object;
}

/*
 * One element of a part that has no behavior of its own: the tag, or what `render` swaps in for it. Named as
 * a hook, so the compiler lets a part hand it its `ref`.
 */
export function useRender({ render, ref, defaultTagName = 'div', props, state }: RenderOptions): ReactElement {
    const refs = Array.isArray(ref) ? (ref as (Ref<any> | undefined)[]) : [ref as Ref<any> | undefined];
    const merged = refs.filter((each) => each !== undefined && each !== null);

    const withRef = merged.length === 0 ? props : { ...props, ref: merged.length === 1 ? merged[0] : mergeRefs<unknown>(...(merged as Ref<unknown>[])) };

    return renderElement(defaultTagName, withRef, render as RenderProp<object> | undefined, state ?? {});
}

/*
 * A render function for an engine part that adds the library's state attributes and still honors the
 * caller's `render`, which then gets the engine's state as its second argument.
 */
export function renderWith<State extends object>(
    defaultTagName: string,
    render: RenderProp<any> | undefined,
    attributes: (state: State) => Record<string, unknown>
): (props: RenderedProps, state: State) => ReactElement {
    return (props, state) => renderElement(defaultTagName, { ...props, ...attributes(state) }, render as RenderProp<State> | undefined, state);
}

/* A present-or-absent attribute. */
export const flag = (on: boolean | undefined): '' | undefined => (on ? '' : undefined);

const REASONS: Record<string, ChangeReason> = {
    'trigger-press': 'trigger-press',
    'trigger-hover': 'trigger-hover',
    'trigger-focus': 'trigger-focus',
    'item-press': 'item-press',
    'item-hover': 'list-navigation',
    'close-press': 'close-press',
    action: 'close-press',
    'clear-press': 'clear-press',
    'input-change': 'input-change',
    'input-commit': 'item-press',
    'outside-press': 'outside-press',
    'trigger-release': 'outside-press',
    'escape-key': 'escape-key',
    back: 'escape-key',
    'focus-out': 'focus-out',
    'window-blur': 'focus-out',
    'list-navigation': 'list-navigation',
    'submenu-switch': 'sibling-open',
    shortcut: 'trigger-press',
    imperative: 'imperative-action'
};

interface EngineDetails {
    readonly reason: string;
    readonly event?: Event;
}

/* The details a caller gets: the engine's reason in the library's words, and always an event. */
export function changeDetailsOf(details: EngineDetails | undefined): ChangeDetails {
    const reason = REASONS[details?.reason ?? ''] ?? 'none';

    return { reason, event: details?.event ?? new Event(reason) };
}

const resolveAnchor = (anchor: PopupAnchor): Element | VirtualAnchor | null => {
    if (anchor === null || anchor === undefined) {
        return null;
    }

    if (typeof anchor === 'function') {
        return anchor();
    }

    if ('current' in anchor && !('getBoundingClientRect' in anchor)) {
        return (anchor as RefObject<Element | null>).current;
    }

    return anchor as Element | VirtualAnchor;
};

const EMPTY_RECT = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) } as DOMRect;

/*
 * The engine reads an anchor again on every check, so a ref or a function becomes a rectangle that asks it
 * each time: a ref set after the popup mounted, and a point that moves, still line it up.
 */
function anchorOf(anchor: PopupAnchor | undefined): HTMLElement | VirtualAnchor | undefined {
    if (anchor === undefined || anchor === null) {
        return undefined;
    }

    if (typeof anchor !== 'function' && 'getBoundingClientRect' in anchor) {
        return anchor as HTMLElement | VirtualAnchor;
    }

    return {
        getBoundingClientRect: () => resolveAnchor(anchor)?.getBoundingClientRect() ?? EMPTY_RECT,
        get contextElement() {
            const resolved = resolveAnchor(anchor);

            return resolved instanceof Element ? resolved : (resolved?.contextElement ?? undefined);
        }
    };
}

export interface EnginePlacement {
    side?: PopupPlacement['side'];
    align?: PopupPlacement['align'];
    sideOffset?: number;
    alignOffset?: number;
    anchor?: HTMLElement | VirtualAnchor;
    collisionPadding?: number;
}

/* The placement props in the engine's terms. It keeps a popup inside the window, which takes the place of `collisionBoundary`. */
export function placementOf(placement: PopupPlacement & { alignOffset?: number }): EnginePlacement {
    const padding = placement.collisionPadding;

    return {
        side: placement.side,
        align: placement.align,
        sideOffset: placement.sideOffset,
        alignOffset: placement.alignOffset,
        anchor: anchorOf(placement.anchor),
        collisionPadding: typeof padding === 'object' ? Math.max(0, ...Object.values(padding).filter((value) => value !== undefined)) : padding
    };
}

type EngineFocus = 'none' | HTMLElement | (() => HTMLElement | null | undefined);

/*
 * Where the focus goes as a popup opens or closes. A function's `false` leaves the focus where it is only
 * once it left the popup; the engine cannot leave it inside one that is going away.
 */
export function focusTargetOf(target: FocusTarget | undefined, popupOf: () => HTMLElement | null): EngineFocus | undefined {
    if (target === undefined || target === true) {
        return undefined;
    }

    if (target === false) {
        return 'none';
    }

    if (typeof target === 'function') {
        return () => {
            const picked = target();

            if (picked instanceof HTMLElement) {
                return picked;
            }

            if (picked !== false || typeof document === 'undefined') {
                return null;
            }

            const active = document.activeElement;

            return active instanceof HTMLElement && popupOf()?.contains(active) === false ? active : null;
        };
    }

    return () => target.current;
}
