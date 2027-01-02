/*
 * Marks which ends of a column hide something, for `scroll-fade-top` and `scroll-fade-y`, which only draw the fade. A
 * ref for the element that scrolls.
 */
export function markScrollFade(scroller: HTMLElement | null): (() => void) | undefined {
    if (scroller === null) {
        return undefined;
    }

    const mark = (): void => {
        scroller.toggleAttribute('data-fade-start', scroller.scrollTop > 0);
        scroller.toggleAttribute('data-fade-end', Math.ceil(scroller.scrollTop + scroller.clientHeight) < scroller.scrollHeight);
    };

    const sizes = new ResizeObserver(mark);

    const watchContent = (): void => {
        for (const child of scroller.children) {
            sizes.observe(child);
        }

        mark();
    };

    // A row that comes in resizes none of the ones already watched.
    const content = new MutationObserver(watchContent);

    sizes.observe(scroller);
    content.observe(scroller, { childList: true });
    scroller.addEventListener('scroll', mark, { passive: true });
    watchContent();

    return () => {
        sizes.disconnect();
        content.disconnect();
        scroller.removeEventListener('scroll', mark);
    };
}
