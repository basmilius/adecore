import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryFolder, write } from '../testing/link-fixture.ts';
import { prepareApp, type MacDevelopmentApp, type MacTools } from './mac-app.ts';

let folder: string;
let calls: string[][];
let electronVersion: string;
let failSigning: boolean;

beforeEach(() => {
    folder = temporaryFolder();
    calls = [];
    electronVersion = '44.5.1';
    failSigning = false;
    write(join(folder, 'Electron.app/Contents/Info.plist'), 'plist');
    write(join(folder, 'Electron.app/Contents/MacOS/Electron'), 'binary');
    write(join(folder, 'Electron.app/Contents/Resources/electron.icns'), 'electron');
    write(join(folder, 'icon.icns'), 'first');
});

afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
});

function app(options: Partial<MacDevelopmentApp> = {}): MacDevelopmentApp {
    return {
        electron: join(folder, 'Electron.app/Contents/MacOS/Electron'),
        outputDirectory: join(folder, 'dist'),
        name: 'Example Dev',
        bundleId: 'com.example.dev',
        icon: join(folder, 'icon.icns'),
        ...options
    };
}

const tools: MacTools = {
    platform: 'darwin',
    run(command, args) {
        if (args.includes('CFBundleVersion')) {
            return `${electronVersion}\n`;
        }

        if (args.includes('CFBundleIconFile')) {
            return 'electron.icns\n';
        }

        calls.push([command, ...args]);

        if (failSigning && command.endsWith('codesign')) {
            throw new Error('No signature');
        }

        return '';
    }
};

/* Whether a call made the copy again, which signs it. */
function copies(options?: Partial<MacDevelopmentApp>): boolean {
    calls = [];
    prepareApp(app(options), tools);

    return calls.some(([command]) => command === '/usr/bin/codesign');
}

test('copies Electron.app under the name, the bundle id, the icon and the extra strings, and signs it last', () => {
    const executable = prepareApp(app({ plist: { NSMicrophoneUsageDescription: 'To dictate.' } }), tools);
    const bundle = join(folder, 'dist/Example Dev.app');
    const plist = join(bundle, 'Contents/Info.plist');

    expect(executable).toBe(join(bundle, 'Contents/MacOS/Electron'));
    expect(existsSync(executable)).toBe(true);
    expect(readFileSync(join(bundle, 'Contents/Resources/electron.icns'), 'utf8')).toBe('first');
    expect(calls).toEqual([
        ['/usr/bin/plutil', '-replace', 'CFBundleIdentifier', '-string', 'com.example.dev', plist],
        ['/usr/bin/plutil', '-replace', 'CFBundleName', '-string', 'Example Dev', plist],
        ['/usr/bin/plutil', '-replace', 'CFBundleDisplayName', '-string', 'Example Dev', plist],
        ['/usr/bin/plutil', '-replace', 'NSMicrophoneUsageDescription', '-string', 'To dictate.', plist],
        ['/usr/bin/codesign', '--force', '--deep', '--sign', '-', bundle]
    ]);
});

test('makes a new copy only when Electron, the icon or an option changed', () => {
    expect(copies()).toBe(true);
    expect(copies()).toBe(false);

    write(join(folder, 'icon.icns'), 'second');
    expect(copies()).toBe(true);
    expect(readFileSync(join(folder, 'dist/Example Dev.app/Contents/Resources/electron.icns'), 'utf8')).toBe('second');

    electronVersion = '45.0.0';
    expect(copies()).toBe(true);
    expect(copies({ plist: { NSMicrophoneUsageDescription: 'To dictate.' } })).toBe(true);
    expect(copies()).toBe(true);
    expect(copies()).toBe(false);
});

test('takes an icon that is a symbolic link', () => {
    const icon = join(folder, 'linked.icns');
    symlinkSync(join(folder, 'icon.icns'), icon);

    expect(copies({ icon })).toBe(true);
    expect(readFileSync(join(folder, 'dist/Example Dev.app/Contents/Resources/electron.icns'), 'utf8')).toBe('first');
});

test('makes the copy again after one that failed halfway', () => {
    copies();
    failSigning = true;
    expect(() => copies({ bundleId: 'com.example.other' })).toThrow('No signature');

    failSigning = false;
    expect(copies()).toBe(true);
});

test('returns the executable as it is on another platform', () => {
    expect(prepareApp(app(), { ...tools, platform: 'linux' })).toBe(app().electron);
    expect(existsSync(join(folder, 'dist'))).toBe(false);
});
