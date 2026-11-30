import type { BrowserWindow, BrowserWindowConstructorOptions, NativeTheme } from 'electron';
import type { ThemeState } from './bridge/theme.ts';
import { TRAFFIC_LIGHTS, trafficLightsAt, type WindowControlsState, windowControlsOf } from './bridge/window-controls.ts';

/* A window as far as its controls go: whether it is fullscreen, when that changes, and where its traffic lights stand. */
export type ControlsWindow = Pick<BrowserWindow, 'isFullScreen' | 'isDestroyed' | 'on' | 'off' | 'setWindowButtonPosition'>;

/* The native window controls a page leaves room for off macOS, with their colors per theme. */
export interface TitleBarOverlay {
    height: number;
    colors: Record<ThemeState['resolved'], NonNullable<ThemeState['overlay']>>;
}

export interface ThemeOptions {
    nativeTheme: Pick<NativeTheme, 'themeSource'>;
    windows: () => readonly BrowserWindow[];
    /* The ground of a window before any page reported one. */
    background: string;
    /* Off macOS, the controls drawn over the page. Without it the window has no controls of its own there. */
    overlay?: TitleBarOverlay;
    /* Off macOS, the system's own title bar and menu bar instead of a page that reaches the top. */
    nativeFrame?: boolean;
    /* Where macOS puts the traffic lights, inset into the page. */
    trafficLights?: { x: number; y: number };
    /* How far a column at the left edge pushes the traffic lights in a new window, until `placeWindowControls` moves them. */
    windowControlsOffset?: number;
    platform?: NodeJS.Platform;
}

/*
 * The theme the pages report, applied to what only the shell paints: every window's ground, so a reload
 * never flashes the other theme, the native controls off macOS, and Chromium's `prefers-color-scheme`.
 */
export const createTheme = (options: ThemeOptions) => {
    const platform = options.platform ?? process.platform;
    const lights = options.trafficLights ?? TRAFFIC_LIGHTS;
    const initialOffset = options.windowControlsOffset ?? 0;
    const offsets = new WeakMap<ControlsWindow, number>();
    const followers = new Map<ControlsWindow, Set<(state: WindowControlsState) => void>>();
    let current: ThemeState | null = null;

    // The position of the lights and the room around them come from the same offset, so they never disagree.
    const controlsOf = (window: ControlsWindow): WindowControlsState =>
        windowControlsOf(platform, { fullscreen: window.isFullScreen(), trafficLights: lights, offset: offsets.get(window) ?? initialOffset });

    const notify = (window: ControlsWindow) => {
        if (window.isDestroyed()) {
            return;
        }

        const state = controlsOf(window);

        followers.get(window)?.forEach((send) => send(state));
    };

    // The colors a page reports win over the ones per theme. Only the two colors are taken from what crossed IPC.
    const overlayOf = (theme: Pick<ThemeState, 'resolved' | 'overlay'>) => {
        if (!options.overlay) {
            return undefined;
        }

        const { color, symbolColor } = theme.overlay ?? options.overlay.colors[theme.resolved];

        return { height: options.overlay.height, color, symbolColor };
    };

    return {
        apply: (theme: ThemeState): void => {
            current = theme;
            options.nativeTheme.themeSource = theme.followsSystem ? 'system' : theme.resolved;
            const overlay = platform === 'darwin' || options.nativeFrame ? undefined : overlayOf(theme);

            for (const window of options.windows()) {
                if (window.isDestroyed()) {
                    continue;
                }

                if (overlay) {
                    window.setTitleBarOverlay(overlay);
                }

                window.setBackgroundColor(theme.background);
            }
        },

        current: (): ThemeState | null => current,

        /* The constructor options of a new window: its own chrome and the ground the others have. Dark until a page says otherwise. */
        windowOptions: (): BrowserWindowConstructorOptions => {
            const overlay = overlayOf(current ?? { resolved: 'dark' });

            const hidden: BrowserWindowConstructorOptions = options.nativeFrame
                ? {}
                : { titleBarStyle: 'hidden', ...(overlay ? { titleBarOverlay: overlay } : {}) };
            const chrome: BrowserWindowConstructorOptions =
                platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: trafficLightsAt(initialOffset, lights) } : hidden;

            return { ...chrome, backgroundColor: current?.background ?? options.background };
        },

        /* The room a page keeps free for the controls of this window, which the app hands its page on a channel of its own. */
        windowControls: controlsOf,

        /* Calls `send` each time the room changes, as the window goes in and out of fullscreen. Returns what stops it. */
        followWindowControls: (window: ControlsWindow, send: (state: WindowControlsState) => void): (() => void) => {
            const changed = () => {
                if (!window.isDestroyed()) {
                    send(controlsOf(window));
                }
            };

            const sends = followers.get(window) ?? new Set();

            sends.add(send);
            followers.set(window, sends);
            window.on('enter-full-screen', changed);
            window.on('leave-full-screen', changed);

            return () => {
                window.off('enter-full-screen', changed);
                window.off('leave-full-screen', changed);
                sends.delete(send);

                if (sends.size === 0) {
                    followers.delete(window);
                }
            };
        },

        /*
         * Moves the traffic lights of an open window as a column at its left edge comes or goes, such as a rail
         * once the page drops its top row, and sends the new room to whoever follows the window. macOS only.
         */
        placeWindowControls: (window: ControlsWindow, offset: number): void => {
            if (platform !== 'darwin' || window.isDestroyed() || (offsets.get(window) ?? initialOffset) === offset) {
                return;
            }

            offsets.set(window, offset);
            window.setWindowButtonPosition(trafficLightsAt(offset, lights));
            notify(window);
        }
    };
};

export type Theme = ReturnType<typeof createTheme>;
