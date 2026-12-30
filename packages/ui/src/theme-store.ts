import { create, type StoreApi, type UseBoundStore } from 'zustand';
import type { ThemeSide } from './theme-scope.ts';
import { withoutTransitions } from './theme-transitions.ts';

export type ThemePreference = ThemeSide | 'system';

export interface ThemeStore {
    preference: ThemePreference;

    /* The side the page draws in: the preference, or what the system asks for. */
    resolved: ThemeSide;

    /* Stores the preference and draws the page in it. */
    setPreference(preference: ThemePreference): void;

    /* Reads the stored preference again, for a storage of the app's own. A read that fails changes nothing. */
    reload(): void;

    /*
     * Draws the page in the stored preference, then follows the system and what another window stores in
     * `localStorage`. Returns what stops the following.
     */
    start(): () => void;
}

/* Without `setState`, which would skip the storage and the page. */
export type ThemeStoreHook = UseBoundStore<Pick<StoreApi<ThemeStore>, 'getState' | 'getInitialState' | 'subscribe'>>;

export interface ThemeStoreOptions {
    /* The key the preference is stored under. */
    key: string;

    /* Where the preference is kept, `localStorage` unless the app hands over its own and calls `reload` when that changed. */
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

/* The person's choice of light, dark or system. The page stays as it is until `start` or `setPreference`. */
export function createThemeStore({ key, storage }: ThemeStoreOptions): ThemeStoreHook {
    const storedOr = (fallback: ThemePreference): ThemePreference => {
        try {
            const value = (storage ?? localStorage).getItem(key);

            return value === 'light' || value === 'dark' ? value : 'system';
        } catch {
            // A browser may refuse storage, and a server has none.
            return fallback;
        }
    };

    const isKeptIn = (area: Storage | null): boolean => {
        try {
            return area === (storage ?? localStorage);
        } catch {
            return false;
        }
    };

    return create<ThemeStore>((set, get) => {
        const show = (preference: ThemePreference): void => {
            const resolved = sideOf(preference);
            const current = get();

            // On the page before the store tells anyone, so a subscriber reads the colors of the new side.
            drawPageIn(resolved);

            if (current.preference !== preference || current.resolved !== resolved) {
                set({ preference, resolved });
            }
        };

        const initial = storedOr('system');

        return {
            preference: initial,
            resolved: sideOf(initial),
            setPreference(preference) {
                try {
                    (storage ?? localStorage).setItem(key, preference);
                } catch {
                    // The page still takes the theme, until it reloads.
                }

                show(preference);
            },
            reload() {
                show(storedOr(get().preference));
            },
            start() {
                const query = systemDark();
                const onSystemChange = (): void => show(get().preference);

                const onStorage = (event: StorageEvent): void => {
                    // The key is null once the whole storage is cleared.
                    if ((event.key === key || event.key === null) && isKeptIn(event.storageArea)) {
                        get().reload();
                    }
                };

                get().reload();
                query?.addEventListener('change', onSystemChange);
                window.addEventListener('storage', onStorage);

                return () => {
                    query?.removeEventListener('change', onSystemChange);
                    window.removeEventListener('storage', onStorage);
                };
            }
        };
    });
}

function systemDark(): MediaQueryList | undefined {
    return globalThis.matchMedia?.('(prefers-color-scheme: dark)');
}

function sideOf(preference: ThemePreference): ThemeSide {
    if (preference !== 'system') {
        return preference;
    }

    return systemDark()?.matches ? 'dark' : 'light';
}

function drawPageIn(side: ThemeSide): void {
    const root = document.documentElement;

    if (root.dataset.theme === side) {
        return;
    }

    withoutTransitions(() => {
        root.dataset.theme = side;
    });
}
