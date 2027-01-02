# Starting Electron

`@adecore/dev/electron` starts an Electron app during development. `launchElectron` waits for your dev server and starts Electron with a clean environment. `prepareMacDevelopmentApp` gives it your name and icon on macOS.

```ts
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { launchElectron, prepareMacDevelopmentApp } from '@adecore/dev/electron';

const desktop = join(import.meta.dirname, '..');

const executable = prepareMacDevelopmentApp({
    electron: createRequire(import.meta.url)('electron') as string,
    outputDirectory: join(desktop, 'dist'),
    name: 'Example Dev',
    bundleId: 'com.example.app.dev',
    icon: join(desktop, 'build/icon.icns')
});

await launchElectron({ executable, waitFor: [process.env.EXAMPLE_DEV_URL] });
```

Run it from the folder with the `package.json` of the desktop app, since Electron starts on the current folder.

## The app on macOS

Electron from npm shows as "Electron" in the Dock and the menu bar. `prepareMacDevelopmentApp` copies `Electron.app`, changes the copy, signs it for this machine and returns the executable to start. It makes a new copy only when Electron, the icon or an option changed. On another platform it returns `electron` as it is.

`MacDevelopmentApp` has these fields:

| Option | Type | |
| --- | --- | --- |
| `electron` | `string` | The executable the `electron` package names |
| `outputDirectory` | `string` | Where the copy goes, such as the folder of the build |
| `name` | `string` | The name in the Dock and the menu bar |
| `bundleId` | `string` | An id of its own, other than the one of the released app |
| `icon` | `string`, optional | An `.icns` file. Without it the copy keeps the icon of Electron |
| `plist` | `Record<string, string>`, optional | More strings for `Info.plist`, such as `NSMicrophoneUsageDescription` |

## The launch

`launchElectron` passes on the arguments of your script and ends the process with the exit code of Electron, or with 1 when it crashed or something killed it. It leaves out `ELECTRON_RUN_AS_NODE`. A terminal inside another Electron app exports that variable, which would turn your app into a plain Node process.

`ElectronLaunch` has these fields:

| Option | Type | |
| --- | --- | --- |
| `executable` | `string` | What the `electron` package or `prepareMacDevelopmentApp` returned |
| `env` | `NodeJS.ProcessEnv`, optional | The environment for Electron, `process.env` without it |
| `waitFor` | `readonly (string \| undefined)[]`, optional | Addresses that must answer first, one after another. After two minutes the launcher says which one did not and starts anyway |
| `quitPipe` | `string`, optional | The variable that tells Electron which descriptor to watch |

## Stopping it

`SIGINT`, `SIGTERM` and `SIGHUP` go on to Electron. That is not enough for an app that asks before it quits, or when something kills the launcher, which leaves Electron running. For those, name a variable in `quitPipe` and let the main process quit when the pipe closes:

```ts
import { Socket } from 'node:net';
import { app } from 'electron';

const descriptor = process.env.EXAMPLE_QUIT_PIPE;
delete process.env.EXAMPLE_QUIT_PIPE;

if (descriptor !== undefined) {
    const pipe = new Socket({ fd: Number(descriptor), readable: true, writable: false });

    pipe.on('close', () => app.exit());
    pipe.on('error', () => undefined);
    pipe.resume();
    pipe.unref();
}
```
