import { useEffect, useState } from 'react';

/* True for `ms` after `start()`, for a check mark that says an action landed. */
export function useFlash(ms: number): [boolean, () => void] {
    const [on, setOn] = useState(false);

    useEffect(() => {
        if (!on) {
            return;
        }

        const timer = setTimeout(() => setOn(false), ms);

        return () => clearTimeout(timer);
    }, [on, ms]);

    return [on, () => setOn(true)];
}
