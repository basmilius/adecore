# Theme preference

A person picks light, dark or the system's theme. The store remembers the pick, writes `data-theme` on `<html>` for the [theme](/ui/guide/theme), and follows the system while set to it.

```ts
import { createThemeStore } from '@adecore/ui';

export const useTheme = createThemeStore({ key: 'my-app.theme' });
```

<Demo src="utilities/theme-preference" />

The demo switches this whole page.

## Start it before the first render

Creating the store reads the preference and leaves the page alone. Call `start` once in the entry module, before React renders:

```tsx
useTheme.getState().start();

createRoot(root).render(<App />);
```

`start` returns a function that stops following the system and other windows. A page that lives as long as the app never needs it.

## Let a person pick

The store is a zustand hook. Its type leaves out `setState`, which would skip the storage and the page, so change it with `setPreference`. `preference` is what the person picked and `resolved` is the side the page draws in:

```tsx
const preference = useTheme((state) => state.preference);
const setPreference = useTheme((state) => state.setPreference);
```

A button that switches between light and dark sets the other side:

```ts
const { resolved, setPreference } = useTheme.getState();

setPreference(resolved === 'dark' ? 'light' : 'dark');
```

A change of theme reaches every element in the same frame. Color transitions, such as the hover of a button, are off for two frames, so nothing fades from the old theme at its own pace. A transition that is running at that moment jumps to its end.

## Hear about a change

Use `subscribe` for what draws outside the page, such as a window frame of a desktop shell. It runs after `data-theme` is on the page, so a token read there has its new value. `start` calls it only if something changed, so report once yourself:

```ts
function reportTheme(): void {
    const { preference, resolved } = useTheme.getState();
    const background = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();

    shell.setTheme({ resolved, followsSystem: preference === 'system', background });
}

useTheme.getState().start();
reportTheme();
useTheme.subscribe(reportTheme);
```

## A storage of your own

The preference is stored in `localStorage` as `light`, `dark` or `system`. Nothing stored, or any other value, reads as `system`, and reading never writes. If the browser refuses storage, a pick lasts until the page reloads. A `getItem` that throws leaves the preference as it is.

Pass `storage` to keep it elsewhere. It takes a `getItem` and a `setItem`, both synchronous:

```ts
export const useTheme = createThemeStore({
    key: 'theme',
    storage: {
        getItem: (key) => settings.get(key) ?? null,
        setItem: (key, preference) => settings.set(key, preference)
    }
});
```

`start` reads the storage again, so a storage that loads late works too: create the store at once and call `start` when the values are there.

The same option reads a preference that is stored in another form. This one was written as JSON:

```ts
storage: {
    getItem: (key) => JSON.parse(localStorage.getItem(key) ?? 'null'),
    setItem: (key, preference) => localStorage.setItem(key, JSON.stringify(preference))
}
```

## Other windows

After `start`, a pick in another window of the same origin arrives through the `storage` event of `localStorage`. Clearing `localStorage` there sets this window to `system`.

The store does not listen for a storage of your own, also when that writes to `localStorage` underneath. Call `reload` when it changed. It reads the preference again and writes nothing:

```ts
window.addEventListener('storage', (event) => {
    // The key is null once the whole storage is cleared.
    if (event.storageArea === localStorage && (event.key === 'my-app.theme' || event.key === null)) {
        useTheme.getState().reload();
    }
});
```

## Before the script loads

`start` is on time for the first render. The browser may already paint the empty page before the entry module runs, in light, because the theme is light without `data-theme`. To get that paint right too, set the attribute from a small script in `<head>`, before the stylesheet:

```html
<meta name="color-scheme" content="light dark" />
<script src="/theme.js"></script>
```

```js
// public/theme.js
(() => {
    let preference = null;

    try {
        preference = localStorage.getItem('my-app.theme');
    } catch {
        // Without storage the page follows the system.
    }

    if (preference !== 'light' && preference !== 'dark') {
        preference = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    document.documentElement.dataset.theme = preference;
})();
```

Serve it as a file from your own origin. A Content Security Policy with `script-src 'self'` allows that and blocks an inline script. Leave out `type="module"`, `async` and `defer`, which let the page paint first. Keep the key and the stored form the same as the store's. If your storage is not readable yet at this point, follow the system here and let `start` correct it.

Set only `data-theme`. The theme sets `color-scheme` from it, and an inline `color-scheme` on `<html>` would stay behind at the next switch.

## Reference

`createThemeStore(options)` takes `ThemeStoreOptions` and returns a zustand store hook (`ThemeStoreHook`).

| Option | Type | Default | |
| --- | --- | --- | --- |
| `key` | `string` | | Required. The key the preference is stored under. |
| `storage` | `Pick<Storage, 'getItem' \| 'setItem'>` | `localStorage` | Where the preference is kept. |

Its state (`ThemeStore`) is:

| Member | |
| --- | --- |
| `preference` | `ThemePreference`: `'light'`, `'dark'` or `'system'`. |
| `resolved` | `ThemeSide`: `'light'` or `'dark'`, the side the page draws in. |
| `setPreference(preference)` | Stores the preference and draws the page in it. |
| `reload()` | Reads the stored preference again. A read that throws changes nothing. |
| `start()` | Draws the page in the stored preference and follows the system, and other windows when the preference is in `localStorage`. Returns a function that stops the following. |

A part of the page that keeps a side of its own is a [`ThemeScope`](/ui/layout/theme-scope).
