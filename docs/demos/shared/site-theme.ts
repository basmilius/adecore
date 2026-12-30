import { createThemeStore } from '@adecore/ui';

const KEY = 'vitepress-theme-appearance';

/*
 * This site keeps its own light and dark switch, which writes `auto` where the store writes `system`.
 * Both tell of a change in this window with a storage event, so the switch and the demo stay in step.
 */
export const useTheme = createThemeStore({
    key: KEY,
    storage: {
        getItem: (key) => localStorage.getItem(key),
        setItem(key, preference) {
            const newValue = preference === 'system' ? 'auto' : preference;

            localStorage.setItem(key, newValue);
            window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
        }
    }
});

export function startTheme(): () => void {
    const { reload, start } = useTheme.getState();

    const onStorage = (event: StorageEvent): void => {
        if (event.storageArea === localStorage && (event.key === KEY || event.key === null)) {
            reload();
        }
    };

    const stop = start();
    window.addEventListener('storage', onStorage);

    return () => {
        stop();
        window.removeEventListener('storage', onStorage);
    };
}
