# Secrets

A secret file keeps a token, a password or a session on disk, encrypted through Electron's `safeStorage`. The app picks the path and passes `safeStorage` in.

```ts
import { safeStorage } from 'electron';
import { createSecretFile } from '@adecore/shell';

const apiKey = createSecretFile(join(app.getPath('userData'), 'api-key.bin'), safeStorage);

await apiKey.write('sk-...');
await apiKey.read(); // 'sk-...'
await apiKey.write(null); // removes the file
```

The `SecretFile` it returns has `read`, `write` and `update`. Make one per file and keep it while the app runs. The app must be ready before the first call, because Electron cannot encrypt earlier on every platform.

## JSON and several secrets

`createJsonSecretFile` stores JSON. Its last argument checks what the file held and throws when that is something else. It returns the content itself, never `null` or a promise.

```ts
import { createJsonSecretFile } from '@adecore/shell';

const secrets = createJsonSecretFile(join(userData, 'secrets.bin'), safeStorage, (value) => SecretsSchema.parse(value));

await secrets.update((names) => ({ ...names, 'mail.token': token }));
```

`update` reads the file, changes it and writes it back before the next read or write of that file runs. Two updates at once both count. `write` replaces the whole file, so use it only for content that belongs together.

## Missing or unreadable

`read` returns `null` when nothing is stored. A stored secret that cannot be opened rejects with an `UnreadableSecretError`, so the app can ask for it again instead of acting as if there never was one. That happens when the system does not decrypt the file, when it cannot decrypt anything now, or when the check of the JSON throws or returns no content.

An error of the disk, such as a missing permission, comes through as Node reports it. A next try can succeed.

`update` rejects in the same cases and leaves the file as it was. Only `write` replaces an unreadable file.

```ts
try {
    return await apiKey.read();
} catch (error) {
    if (error instanceof UnreadableSecretError) {
        return askAgain();
    }

    throw error;
}
```

## Errors

A `write` or `update` that rejects left the file as it was. One that resolves put the change in place. The folder is flushed to disk after that. If only that flush fails, the call still resolves and the console gets a warning with the path and the error code. A power cut soon after can then bring the old secret back.

No error carries a secret. An error thrown by the JSON check, by the callback of `update`, by turning the content into JSON or by the encryption can quote what it saw. The package replaces it with an error that names only the file, without a cause. A callback that has to report its own problem stores that outside the error.

## Without encryption

Some systems have no keychain, such as a Linux desktop without a keyring. A secret then stays in memory until the app quits, and nothing goes to disk. A `write` also removes the file of the secret it replaces, or the next start would read the old one. Ask `safeStorage.isEncryptionAvailable()` to tell the person that the secret does not survive a restart, or to refuse it.

On Linux, `safeStorage.setUsePlainTextEncryption(true)` makes Electron encrypt with a fixed password. That protects nothing, so an app with secrets leaves it off.

## On disk

The file holds the bytes of `safeStorage.encryptString` and nothing else, so a file that an app encrypted itself stays readable. A write replaces the file as a whole, so one that is cut off leaves the old secret in place. Only the person can read the file (mode `0600`), and a folder it has to create gets mode `0700`.

`SecretCipher` is the part of `safeStorage` the package uses, for a stand-in in a test.
