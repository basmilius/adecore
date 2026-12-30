const ATTRIBUTE = 'data-theme-changing';

let frame: number | null = null;

/*
 * Makes a change of colors on the page at once: an element with a color transition would otherwise fade
 * from the old theme into the new one at its own pace. Nothing transitions while the attribute is on
 * (`theme.css`). It goes after two frames, since the first still has to paint the new colors.
 */
export function withoutTransitions(change: () => void): void {
    const root = document.documentElement;

    if (frame !== null) {
        cancelAnimationFrame(frame);
    }

    root.setAttribute(ATTRIBUTE, '');
    change();

    frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
            frame = null;
            root.removeAttribute(ATTRIBUTE);
        });
    });
}
