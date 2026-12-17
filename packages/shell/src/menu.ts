import type { MenuItemConstructorOptions } from 'electron';
import { MENU_BAR_ROLES, MENU_ROLES, type MenuNode, type MenuSpec } from './bridge/menu.ts';
import type { PageKeys } from './page-keys.ts';

/* Named instead of the role, because the role follows the focused web contents, which is a guest page as soon as one has the keyboard. */
export function devToolsAccelerator(platform: NodeJS.Platform = process.platform): string {
    return platform === 'darwin' ? 'Alt+Command+I' : 'Ctrl+Shift+I';
}

export interface MenuTemplateOptions<Action extends string> {
    /* A command picked from the menu; `byKey` when Electron says its accelerator fired it. */
    run: (id: string, byKey: boolean) => void;
    /* What the shell draws for one of its own actions, or null to leave it out. */
    shellItem: (action: Action, label: string) => MenuItemConstructorOptions | null;
    platform?: NodeJS.Platform;
}

export function menuTemplateOf<Action extends string>(spec: MenuSpec<Action>, options: MenuTemplateOptions<Action>): MenuItemConstructorOptions[] | null {
    if (!Array.isArray(spec?.menus)) {
        return null;
    }

    const platform = options.platform ?? process.platform;

    const itemOf = (node: MenuNode<Action>): MenuItemConstructorOptions | null => {
        switch (node.kind) {
            case 'separator':
                return { type: 'separator' };
            case 'submenu':
                return { label: node.label, enabled: node.enabled ?? true, submenu: itemsOf(node.items) };
            case 'role':
                return MENU_ROLES.includes(node.role) ? { role: node.role, label: node.label } : null;
            case 'shell':
                return options.shellItem(node.action, node.label);
            case 'command':
                return {
                    label: node.label,
                    type: node.checked === undefined ? 'normal' : node.radio === true ? 'radio' : 'checkbox',
                    checked: node.checked ?? false,
                    enabled: node.enabled ?? true,
                    ...(node.accelerator ? { accelerator: node.accelerator } : {}),
                    // Off macOS the page sees a key first and runs its own command, and Electron fires a registered accelerator only
                    // for a key the page let pass. `createMenuCommands` drops that as a key the page had (`pageKeys`), so registering
                    // would only add a menu command for a key typed in a guest page, which bypasses the page.
                    registerAccelerator: platform === 'darwin',
                    click: (_item, _window, event) => options.run(node.id, event.triggeredByAccelerator === true)
                };
        }
    };

    const itemsOf = (nodes: readonly MenuNode<Action>[]): MenuItemConstructorOptions[] =>
        nodes.map(itemOf).filter((item): item is MenuItemConstructorOptions => item !== null);

    return spec.menus.map((menu) => ({
        label: menu.label,
        ...(menu.role !== undefined && MENU_BAR_ROLES.includes(menu.role) ? { role: menu.role } : {}),
        submenu: itemsOf(menu.items)
    }));
}

export interface StaticMenuOptions {
    appName: string;
    toggleDevTools: () => void;
    /* At the top of the app menu on macOS, such as About and Settings. */
    appItems?: MenuItemConstructorOptions[];
    /* Right above Quit, on every platform. */
    quitItems?: MenuItemConstructorOptions[];
    /* A File menu of their own, such as New Window, which a macOS app with no window open can only reach here. Above the quit items elsewhere. */
    fileItems?: MenuItemConstructorOptions[];
    platform?: NodeJS.Platform;
}

function withSeparator(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
    return items.length > 0 ? [...items, { type: 'separator' }] : [];
}

/*
 * The menu until the page sends its own, and while no window is open, so Quit is always there. The View
 * menu leaves out reload and zoom: their keys are taken before the page sees them, and a reload drops its state.
 */
export function staticMenuTemplate(options: StaticMenuOptions): MenuItemConstructorOptions[] {
    const platform = options.platform ?? process.platform;
    const appItems = options.appItems ?? [];
    const quitItems = options.quitItems ?? [];
    const fileItems = options.fileItems ?? [];

    const appMenu: MenuItemConstructorOptions =
        platform === 'darwin'
            ? {
                  label: options.appName,
                  submenu: [
                      ...withSeparator(appItems),
                      { role: 'services' },
                      { type: 'separator' },
                      { role: 'hide' },
                      { role: 'hideOthers' },
                      { role: 'unhide' },
                      { type: 'separator' },
                      ...quitItems,
                      { role: 'quit' }
                  ]
              }
            : fileItems.length > 0 || quitItems.length > 0
              ? { label: 'File', submenu: [...withSeparator(fileItems), ...withSeparator(quitItems), { role: 'quit' }] }
              : { role: 'fileMenu' };

    const fileMenu: MenuItemConstructorOptions[] = platform === 'darwin' && fileItems.length > 0 ? [{ label: 'File', submenu: fileItems }] : [];

    const viewMenu: MenuItemConstructorOptions = {
        label: 'View',
        submenu: [
            { label: 'Toggle Developer Tools', accelerator: devToolsAccelerator(platform), click: () => options.toggleDevTools() },
            { type: 'separator' },
            { role: 'togglefullscreen' }
        ]
    };

    return [appMenu, ...fileMenu, { role: 'editMenu' }, viewMenu, { role: 'windowMenu' }];
}

export interface MenuWindow {
    isMinimized(): boolean;
    show(): void;
    readonly webContents: { send(channel: string, ...args: unknown[]): void };
}

export interface MenuCommandOptions {
    pageKeys: PageKeys;
    window: () => MenuWindow | null;
    /* True while the keyboard is in a page that never hands a key to the app's page, such as a guest. */
    keyBypassesPage?: () => boolean;
}

/*
 * Runs a menu command in the page (`menu:run`). One fired by a key the page already had is dropped: its
 * listeners answered it or let it pass. Only a minimized window is shown, since showing activates the app.
 */
export const createMenuCommands =
    (options: MenuCommandOptions) =>
    (id: string, byKey: boolean): void => {
        if (byKey && !(options.keyBypassesPage?.() ?? false) && options.pageKeys.take()) {
            return;
        }

        const window = options.window();

        if (window?.isMinimized()) {
            window.show();
        }

        window?.webContents.send('menu:run', id);
    };
