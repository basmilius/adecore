import { useEffect, useState } from 'react';

/*
 * Whether Option or Alt is down, for a button that says what a press with it does. It only follows the
 * key and binds nothing to it. The window can lose the keyboard with the key still down, and then
 * nobody hears it go up, so a blur counts as letting go.
 */
export function useAltHeld(watching: boolean): boolean {
    const [held, setHeld] = useState(false);

    useEffect(() => {
        if (!watching) {
            return;
        }

        const follow = (e: KeyboardEvent): void => setHeld(e.altKey);
        const release = (): void => setHeld(false);
        window.addEventListener('keydown', follow, true);
        window.addEventListener('keyup', follow, true);
        window.addEventListener('blur', release);

        return () => {
            window.removeEventListener('keydown', follow, true);
            window.removeEventListener('keyup', follow, true);
            window.removeEventListener('blur', release);
            release();
        };
    }, [watching]);

    return held;
}
