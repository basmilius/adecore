import { useEffect, useState } from 'react';

/*
 * Whether `element` is near the viewport, with room to spare so it is ready by the time it scrolls in.
 * Without an observer (a server render, a test) it counts as in view.
 */
export function useInView(element: Element | null): boolean {
    const [inView, setInView] = useState(typeof IntersectionObserver === 'undefined');

    useEffect(() => {
        if (element === null || typeof IntersectionObserver === 'undefined') {
            return;
        }

        const observer = new IntersectionObserver((entries) => setInView(entries.at(-1)?.isIntersecting ?? false), { rootMargin: '200px' });
        observer.observe(element);

        return () => observer.disconnect();
    }, [element]);

    return inView;
}
