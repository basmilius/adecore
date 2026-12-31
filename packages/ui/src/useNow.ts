import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

/*
 * Calls `tick` every `intervalMs` while the page is on screen. A page nobody sees has no clock to keep, so it holds no
 * timer there, and ticks once as it comes back, before a person reads an old time.
 */
function startTicking(tick: () => void, intervalMs: number): () => void {
    let timer: number | null = null;

    const stop = (): void => {
        if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
        }
    };

    const start = (): void => {
        timer ??= window.setInterval(tick, intervalMs);
    };

    const follow = (): void => {
        if (document.visibilityState === 'hidden') {
            stop();
        } else if (timer === null) {
            tick();
            start();
        }
    };

    if (document.visibilityState !== 'hidden') {
        start();
    }

    document.addEventListener('visibilitychange', follow);

    return () => {
        document.removeEventListener('visibilitychange', follow);
        stop();
    };
}

/* Starts at the time it was mounted or began to tick, so a panel that comes back mid-session does not read an old time until the first tick. */
export function useNow(intervalMs: number, ticking = true): number {
    const [now, setNow] = useState(Date.now);
    const [wasTicking, setWasTicking] = useState(ticking);

    if (ticking !== wasTicking) {
        setWasTicking(ticking);

        if (ticking) {
            setNow(Date.now);
        }
    }

    useEffect(() => {
        if (!ticking) {
            return;
        }

        return startTicking(() => setNow(Date.now()), intervalMs);
    }, [intervalMs, ticking]);

    return now;
}

/* Written straight into the node: a thread that re-renders every second re-renders every row it draws with it. */
export function useTickingText(render: () => string, intervalMs = 1000): RefObject<HTMLSpanElement | null> {
    const ref = useRef<HTMLSpanElement>(null);
    const latest = useRef(render);

    const tick = useCallback((): void => {
        if (ref.current !== null) {
            ref.current.textContent = latest.current();
        }
    }, []);

    useEffect(() => startTicking(tick, intervalMs), [intervalMs, tick]);

    /* After every render as well, so a language or region change lands without waiting for the next tick. A hidden page reads the last render as it comes back. */
    useEffect(() => {
        latest.current = render;

        if (document.visibilityState !== 'hidden') {
            tick();
        }
    });

    return ref;
}
