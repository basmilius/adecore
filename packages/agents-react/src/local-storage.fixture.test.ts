/*
 * Browser storage for a test, which Bun does not have. Named as a test so the package does not ship
 * it; it holds none.
 */
import { lendGlobals } from './page-globals.fixture.test';

/* `quota` is the longest value it takes. Call `restore` when the test is done. */
export function lendLocalStorage(quota = Infinity): { items: Map<string, string>; restore(): void } {
    const items = new Map<string, string>();

    const restore = lendGlobals({
        localStorage: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => {
                if (value.length > quota) {
                    throw new Error('QuotaExceededError');
                }

                items.set(key, value);
            }
        }
    });

    return { items, restore };
}
