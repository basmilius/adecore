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

    /* Reads the stored preference again, for a storage that tells of a change itself. */
    reload(): void;

    /*
     * Draws the page in the stored preference, then follows the system and what another window stores in
     * `localStorage`. Returns what stops the following.
     */
    start(): () => void;
}

export type ThemeStoreHook = UseBoundStore<StoreApi<ThemeStore>>;

export interface ThemeStoreOptions {
    /* The key the preference is stored under. */
    key: string;

    /* Where the preference is kept, `localStorage` unless the app hands over its own. */
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

/* The person's choice of light, dark or system. The page stays as it is until `start` or `setPreference`. */
export function createThemeStore({ key, storage }: ThemeStoreOptions): ThemeStoreHook {
    const stored = (): ThemePreference => {
        try {
            const value = (storage ?? localStorage).getItem(key);

            return value === 'light' || value === 'dark' ? value : 'system';
        } catch {
            // A browser may refuse storage, and a server has none.
            return 'system';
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

        const initial = stored();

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
                show(stored());
            },
            start() {
                const query = systemDark();
                const onSystemChange = (): void => show(get().preference);

                const onStorage = (event: StorageEvent): void => {
                    // The key is null once the whole storage is cleared.
                    if (event.key === key || event.key === null) {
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
