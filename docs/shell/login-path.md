# Login path

An app opened from the Dock or a desktop launcher inherits a bare `PATH`. It misses what the person's shell profile adds, so a command line tool that a terminal finds is missing in the app. `loadLoginPath` asks the login shell for its `PATH`.

```ts
import { fileStorage, loadLoginPath } from '@adecore/shell';

if (app.isPackaged) {
    const path = await loadLoginPath({ storage: fileStorage(join(app.getPath('userData'), 'login-path.json')) });

    process.env.PATH = path ?? process.env.PATH;
}
```

An app started from a terminal already has the right `PATH`, so a checkout skips the question. The function changes no environment itself. The app hands the answer to the processes it starts, or sets its own `PATH` as above. Call it once per start and keep the answer. It needs nothing from Electron, so a utility process can call it too.

## A slow profile

A shell profile can take seconds. Only a start with nothing stored waits for the shell. Every later start gets the stored answer at once, and the shell is asked in the background. A changed answer goes into the storage for the start after.

A shell that has not answered after 15 seconds (`timeoutMs`) is killed. An answer that was stored before stays, and later starts keep using it. With nothing stored, the next start waits again.

## No answer

`loadLoginPath` never rejects. It returns `null` on Windows, without a login shell, and when a first start gets no answer. The app then keeps the `PATH` it has. A failed write to the storage is a warning in the console, and the next start asks again.

The shell has to accept `-ilc`, as zsh, Bash and fish do. `csh` and `tcsh` refuse it, so a person with one of those gets `null`, or the answer that was stored before they changed shells.

## Storage

The storage is the same `WindowStateStorage` that [window state](/shell/window-state#storage) uses, so `fileStorage` fits. The folder of the file has to exist. The file holds `{ "path": "..." }`.

The [reference](/shell/reference#loginpathoptions) lists the `LoginPathOptions`.
