import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Raise this when the steps below change, so the next start makes the copy again.
const RECIPE = 1;

export interface MacDevelopmentApp {
    /** The executable the `electron` package names. */
    readonly electron: string;

    /** Where the copy goes, such as the folder of the build. */
    readonly outputDirectory: string;

    readonly name: string;
    readonly bundleId: string;

    /** An `.icns` file. Without it the copy keeps Electron's icon. */
    readonly icon?: string;

    /** More strings for `Info.plist`, such as why the app uses the microphone. */
    readonly plist?: Readonly<Record<string, string>>;
}

export interface MacTools {
    readonly platform: NodeJS.Platform;
    run(command: string, args: readonly string[]): string;
}

const MAC_TOOLS: MacTools = {
    platform: process.platform,
    run: (command, args) => execFileSync(command, args, { encoding: 'utf8' })
};

/**
 * Copies Electron.app under the name, bundle id and icon of the app, so macOS shows those during development, and
 * returns the executable to start. A later call makes a new copy only when Electron, the icon or an option changed.
 * On another platform it returns `electron` as it is.
 */
export function prepareMacDevelopmentApp(app: MacDevelopmentApp): string {
    return prepareApp(app, MAC_TOOLS);
}

export function prepareApp({ electron, outputDirectory, name, bundleId, icon, plist = {} }: MacDevelopmentApp, tools: MacTools): string {
    if (tools.platform !== 'darwin') {
        return electron;
    }

    const source = resolve(dirname(electron), '..', '..');
    const target = join(outputDirectory, `${name}.app`);
    const targetPlist = join(target, 'Contents', 'Info.plist');
    const marker = join(outputDirectory, '.mac-development-app');
    const read = (key: string, file: string): string => tools.run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file]).trim();
    const iconHash = icon === undefined ? null : createHash('sha256').update(readFileSync(icon)).digest('hex');
    const version = read('CFBundleVersion', join(source, 'Contents', 'Info.plist'));
    const expected = JSON.stringify([RECIPE, version, name, bundleId, iconHash, plist]);

    if (!existsSync(target) || !existsSync(marker) || readFileSync(marker, 'utf8') !== expected) {
        // Gone before the copy changes, so a start that stops halfway leaves none that vouches for it.
        rmSync(marker, { force: true });
        rmSync(target, { recursive: true, force: true });
        cpSync(source, target, { recursive: true, verbatimSymlinks: true });

        const strings = { CFBundleIdentifier: bundleId, CFBundleName: name, CFBundleDisplayName: name, ...plist };

        for (const [key, value] of Object.entries(strings)) {
            tools.run('/usr/bin/plutil', ['-replace', key, '-string', value, targetPlist]);
        }

        if (icon !== undefined) {
            // Unlike `cpSync`, this follows an icon that is a symbolic link.
            copyFileSync(icon, join(target, 'Contents', 'Resources', read('CFBundleIconFile', targetPlist)));
        }

        // A changed bundle has to be signed again before macOS starts it.
        tools.run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', target]);
        writeFileSync(marker, expected);
    }

    return join(target, 'Contents', 'MacOS', 'Electron');
}
