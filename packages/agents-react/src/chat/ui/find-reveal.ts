import { createContext, useContext, useEffect, useEffectEvent } from 'react';
import type { ChatFindField, FindReveal } from '../../host/host';

/* The hit the find bar is on, so the row that folds it away can open. */
export const FindRevealContext = createContext<FindReveal | null>(null);

/* Opens a fold of this item while the find bar is on a hit inside it; it stays open once the bar moves on, as if a person opened it. */
export function useOpenForFind(itemId: string, field: ChatFindField, setOpen: (open: boolean) => void): void {
    const reveal = useContext(FindRevealContext);
    const wanted = reveal !== null && reveal.itemId === itemId && reveal.field === field;

    const open = useEffectEvent(() => setOpen(true));

    // Only when the bar moves, so a person can close it again while the bar is still on it.
    useEffect(() => {
        if (wanted) {
            open();
        }
    }, [wanted, reveal]);
}
