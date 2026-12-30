import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createThemeStore, type ThemePreference, type ThemeStoreHook } from './theme-store.ts';

const KEY = 'app.theme';
const root = document.documentElement;

let systemIsDark: boolean;
let query: EventTarget;
let frames: FrameRequestCallback[];
let restore: (() => void)[];

beforeEach(() => {
    systemIsDark = false;
    query = new EventTarget();
    Object.defineProperty(query, 'matches', { get: () => systemIsDark });
    frames = [];

    const spies = [
        spyOn(globalThis, 'matchMedia').mockImplementation(() => query as MediaQueryList),
        spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback)),
        spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((handle) => {
            frames[handle - 1] = () => {};
        })
    ];

    restore = spies.map((spy) => () => spy.mockRestore());
});

afterEach(() => {
    // The guard waits for its frames across stores, so none may be left for the next test.
    paint();
    paint();

    for (const undo of restore) {
        undo();
    }

    localStorage.clear();
    root.removeAttribute('data-theme');
});

function paint(): void {
    const due = frames;

    // Handles count on from here, as a cancel finds its frame by its place.
    frames = [];
    due.forEach((callback) => callback(0));
}

function turnSystem(dark: boolean): void {
    systemIsDark = dark;
    query.dispatchEvent(new Event('change'));
}

function otherWindowStores(value: string | null): void {
    if (value === null) {
        localStorage.clear();
    } else {
        localStorage.setItem(KEY, value);
    }

    tellOfStorage(localStorage, value === null ? null : KEY);
}

function tellOfStorage(storageArea: Storage, key: string | null): void {
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea }));
}

function started() {
    const useTheme = createThemeStore({ key: KEY });

    restore.push(useTheme.getState().start());

    return useTheme;
}

describe('a theme store', () => {
    test('reads the stored preference and leaves the page alone until it starts', () => {
        localStorage.setItem(KEY, 'dark');

        const useTheme = createThemeStore({ key: KEY });

        expect(useTheme.getState()).toMatchObject({ preference: 'dark', resolved: 'dark' });
        expect(root.dataset.theme).toBeUndefined();

        restore.push(useTheme.getState().start());

        expect(root.dataset.theme).toBe('dark');
    });

    test.each([null, 'system', 'auto', '"dark"'])('follows the system with %p stored, and keeps what is stored', (value) => {
        if (value !== null) {
            localStorage.setItem(KEY, value);
        }

        systemIsDark = true;

        expect(started().getState()).toMatchObject({ preference: 'system', resolved: 'dark' });
        expect(localStorage.getItem(KEY)).toBe(value);
    });

    test('stores a pick and draws the page in it', () => {
        const useTheme = started();

        useTheme.getState().setPreference('dark');

        expect(useTheme.getState()).toMatchObject({ preference: 'dark', resolved: 'dark' });
        expect(localStorage.getItem(KEY)).toBe('dark');
        expect(root.dataset.theme).toBe('dark');
    });

    test('follows the system only while set to it, until it is stopped', () => {
        const useTheme = createThemeStore({ key: KEY });
        const stop = useTheme.getState().start();

        turnSystem(true);
        expect(root.dataset.theme).toBe('dark');

        useTheme.getState().setPreference('light');
        turnSystem(false);
        turnSystem(true);
        expect(root.dataset.theme).toBe('light');

        useTheme.getState().setPreference('system');
        expect(root.dataset.theme).toBe('dark');

        stop();
        turnSystem(false);
        expect(root.dataset.theme).toBe('dark');
    });

    test('follows another window, and a storage that was cleared', () => {
        const useTheme = started();

        otherWindowStores('dark');
        expect(useTheme.getState().preference).toBe('dark');
        expect(root.dataset.theme).toBe('dark');

        otherWindowStores(null);
        expect(useTheme.getState().preference).toBe('system');
        expect(root.dataset.theme).toBe('light');
    });

    test('tells of a change of preference or side once, with the page already in the new side', () => {
        const heard: [ThemePreference, string | undefined][] = [];
        const useTheme = started();

        useTheme.subscribe(({ preference }) => heard.push([preference, root.dataset.theme]));
        useTheme.getState().setPreference('light');
        useTheme.getState().setPreference('light');
        useTheme.getState().setPreference('system');
        turnSystem(true);

        expect(heard).toEqual([
            ['light', 'light'],
            ['system', 'light'],
            ['system', 'dark']
        ]);
    });

    test('keeps the preference in the storage it is handed, read again at the start', () => {
        const values = new Map<string, string>();
        const useTheme = createThemeStore({
            key: KEY,
            storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) }
        });

        values.set(KEY, 'dark');
        restore.push(useTheme.getState().start());
        expect(root.dataset.theme).toBe('dark');

        useTheme.getState().setPreference('light');
        expect(values.get(KEY)).toBe('light');
        expect(localStorage.getItem(KEY)).toBeNull();

        values.set(KEY, 'dark');
        useTheme.getState().reload();
        expect(useTheme.getState().preference).toBe('dark');
    });

    test('still changes the page when the storage refuses', () => {
        const refuse = (): never => {
            throw new Error('denied');
        };

        const useTheme = createThemeStore({ key: KEY, storage: { getItem: refuse, setItem: refuse } });

        restore.push(useTheme.getState().start());
        useTheme.getState().setPreference('dark');

        expect(useTheme.getState().preference).toBe('dark');
        expect(root.dataset.theme).toBe('dark');
    });

    test('hears nothing of another storage area, also with the same key', () => {
        const useTheme = started();

        // Written past the store, so only a reload would find it.
        localStorage.setItem(KEY, 'dark');
        tellOfStorage(sessionStorage, KEY);
        tellOfStorage(sessionStorage, null);
        expect(useTheme.getState().preference).toBe('system');

        tellOfStorage(localStorage, KEY);
        expect(useTheme.getState().preference).toBe('dark');
    });

    test('leaves a storage of its own to reload, so a refused write outlives what other storages do', () => {
        const useTheme = createThemeStore({
            key: KEY,
            storage: {
                getItem: () => null,
                setItem() {
                    throw new Error('denied');
                }
            }
        });

        restore.push(useTheme.getState().start());
        useTheme.getState().setPreference('dark');

        for (const area of [sessionStorage, localStorage]) {
            tellOfStorage(area, KEY);
            tellOfStorage(area, null);
        }

        expect(useTheme.getState().preference).toBe('dark');
        expect(root.dataset.theme).toBe('dark');

        useTheme.getState().reload();
        expect(useTheme.getState().preference).toBe('system');
    });

    test('keeps the preference when a read fails, and follows the system when nothing is stored', () => {
        let broken = false;
        let value: string | null = 'dark';

        const useTheme = createThemeStore({
            key: KEY,
            storage: {
                getItem() {
                    if (broken) {
                        throw new Error('denied');
                    }

                    return value;
                },
                setItem() {}
            }
        });

        restore.push(useTheme.getState().start());
        broken = true;
        useTheme.getState().reload();
        expect(useTheme.getState().preference).toBe('dark');

        broken = false;
        value = null;
        useTheme.getState().reload();
        expect(useTheme.getState().preference).toBe('system');
    });

    test('offers no way around setPreference', () => {
        // The type is the check: a state set from outside would skip the storage and the page.
        const exposed: 'setState' extends keyof ThemeStoreHook ? true : false = false;

        expect(exposed).toBe(false);
    });

    test('holds every transition until the second frame after the last change', () => {
        const useTheme = started();
        const held = (): boolean => root.hasAttribute('data-theme-changing');

        paint();
        paint();
        expect(held()).toBe(false);

        useTheme.getState().setPreference('dark');
        expect(held()).toBe(true);

        paint();
        useTheme.getState().setPreference('light');
        paint();
        expect(held()).toBe(true);

        paint();
        expect(held()).toBe(false);
    });

    test('holds no transition when the page already draws in that side', () => {
        root.dataset.theme = 'light';
        started();

        expect(root.hasAttribute('data-theme-changing')).toBe(false);
    });
});
