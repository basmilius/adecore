import type { ThemeStoreOptions } from '@adecore/ui';

/*
 * This site keeps its own light and dark switch, which writes `auto` where the store writes `system`.
 * It hears a change from this window only as an event, so the switch and the demo stay in step.
 */
export const SITE_THEME: ThemeStoreOptions = {
    key: 'vitepress-theme-appearance',
    storage: {
        getItem: (key) => localStorage.getItem(key),
        setItem(key, preference) {
            const newValue = preference === 'system' ? 'auto' : preference;

            localStorage.setItem(key, newValue);
            window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
        }
    }
};
