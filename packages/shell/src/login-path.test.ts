import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { loadLoginPath, type LoginPathOptions } from './login-path.ts';
import { fileStorage } from './window-state.ts';

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function memoryStorage(text: string | null = null) {
    const written: string[] = [];

    return {
        written,
        read: () => text,
        write: (next: string) => {
            written.push(next);
        }
    };
}

/* A login shell that says only what the test makes it say, with a timer that only the test runs. */
function fakeShell() {
    const signals: unknown[] = [];

    const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        kill: (signal: unknown) => {
            signals.push(signal);

            return true;
        }
    });

    let expire: (() => void) | null = null;
    let command = '';

    const options = {
        shell: '/bin/zsh',
        platform: 'darwin',
        spawn: (_shell, args) => {
            command = args[1] ?? '';

            return child as unknown as ReturnType<NonNullable<LoginPathOptions['spawn']>>;
        },
        setTimeout: (run) => {
            expire = run;
        },
        clearTimeout: () => {
            expire = null;
        }
    } satisfies Partial<LoginPathOptions>;

    return {
        child,
        signals,
        options,
        waiting: () => expire !== null,
        expire: () => expire?.(),
        /* What `printf` in the command prints for this PATH. */
        answerOf: (path: string) => {
            const [format = '', ...words] = [...command.matchAll(/'([^']*)'|"\$PATH"/g)].map((word) => word[1] ?? path);

            return format.replaceAll('%s', () => words.shift() ?? '');
        },
        command: () => command
    };
}

describe('loadLoginPath', () => {
    test('a first start waits for the shell and stores its answer', async () => {
        const shell = fakeShell();
        const storage = memoryStorage();
        let path: string | null | undefined;

        const loading = loadLoginPath({ ...shell.options, storage }).then((answer) => {
            path = answer;
        });

        await settled();
        expect(path).toBeUndefined();

        const answer = shell.answerOf('/opt/homebrew/bin:/usr/bin');
        shell.child.stdout.write(`welcome\n${answer.slice(0, 30)}`);
        shell.child.stdout.write(answer.slice(30));
        await loading;

        expect(path).toBe('/opt/homebrew/bin:/usr/bin');
        expect(storage.written).toEqual(['{"path":"/opt/homebrew/bin:/usr/bin"}\n']);
        expect(shell.signals).toEqual(['SIGKILL']);
        expect(shell.waiting()).toBe(false);
    });

    test('a later start takes the stored answer at once and stores a changed one for the next', async () => {
        const shell = fakeShell();
        const storage = memoryStorage('{"path":"/old/bin"}');

        expect(await loadLoginPath({ ...shell.options, storage })).toBe('/old/bin');
        expect(storage.written).toEqual([]);

        shell.child.stdout.write(shell.answerOf('/new/bin'));
        await settled();
        expect(storage.written).toEqual(['{"path":"/new/bin"}\n']);
    });

    test('the same answer writes nothing', async () => {
        const shell = fakeShell();
        const storage = memoryStorage('{"path":"/usr/bin"}');

        await loadLoginPath({ ...shell.options, storage });
        shell.child.stdout.write(shell.answerOf('/usr/bin'));
        await settled();
        expect(shell.waiting()).toBe(false);
        expect(storage.written).toEqual([]);
    });

    test('a shell that hangs is killed after the timeout', async () => {
        const shell = fakeShell();
        const storage = memoryStorage();
        const loading = loadLoginPath({ ...shell.options, storage });

        shell.expire();
        expect(await loading).toBeNull();
        expect(shell.signals).toEqual(['SIGKILL']);
        expect(storage.written).toEqual([]);
    });

    test('a shell that is missing, or ends or prints nothing between the markers, gives no PATH', async () => {
        const missing = fakeShell();
        const missed = loadLoginPath({ ...missing.options, storage: memoryStorage() });
        missing.child.emit('error', new Error('ENOENT'));
        expect(await missed).toBeNull();

        const ended = fakeShell();
        const silent = loadLoginPath({ ...ended.options, storage: memoryStorage() });
        ended.child.emit('close');
        expect(await silent).toBeNull();

        const empty = fakeShell();
        const nothing = loadLoginPath({ ...empty.options, storage: memoryStorage() });
        empty.child.stdout.write(empty.answerOf(''));
        expect(await nothing).toBeNull();
    });

    test('a damaged file counts as a first start', async () => {
        for (const text of ['{"path":', '{"path":""}', '{"path":7}', 'null']) {
            const shell = fakeShell();
            const loading = loadLoginPath({ ...shell.options, storage: memoryStorage(text) });
            shell.child.stdout.write(shell.answerOf('/usr/bin'));
            expect(await loading).toBe('/usr/bin');
        }
    });

    test('an answer that cannot be stored still counts for this start', async () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined);

        try {
            const shell = fakeShell();

            const loading = loadLoginPath({
                ...shell.options,
                storage: {
                    read: () => null,
                    write: () => {
                        throw new Error('disk full');
                    }
                }
            });

            shell.child.stdout.write(shell.answerOf('/usr/bin'));
            expect(await loading).toBe('/usr/bin');
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });

    test('a profile that echoes the command before it runs does not pass for the answer', async () => {
        const shell = fakeShell();
        const loading = loadLoginPath({ ...shell.options, storage: memoryStorage() });

        shell.child.stdout.write(`+ ${shell.command()}\n+ ${shell.command().replaceAll(/['"]/g, '')}\n`);
        shell.child.stdout.write(shell.answerOf('/usr/bin'));
        expect(await loading).toBe('/usr/bin');
    });

    test('an answer that arrives letter by letter after a lot of noise is found', async () => {
        const shell = fakeShell();
        const loading = loadLoginPath({ ...shell.options, storage: memoryStorage() });

        shell.child.stdout.write('_'.repeat(200_000));

        for (const letter of shell.answerOf('/usr/bin')) {
            shell.child.stdout.write(letter);
        }

        expect(await loading).toBe('/usr/bin');
    });

    test('an answer without an end is given up on before the timeout', async () => {
        const shell = fakeShell();
        const loading = loadLoginPath({ ...shell.options, storage: memoryStorage() });

        shell.child.stdout.write(shell.answerOf('x'.repeat(2 * 1024 * 1024)).slice(0, -1));
        await settled();
        expect(shell.waiting()).toBe(false);
        shell.expire();
        expect(await loading).toBeNull();
    });

    test('a shell that could not start for want of file descriptors has no output, and its error is caught', async () => {
        const shell = fakeShell();
        const child = Object.assign(new EventEmitter(), { stdout: undefined, kill: () => false });

        const loading = loadLoginPath({
            ...shell.options,
            spawn: () => child as unknown as ReturnType<NonNullable<LoginPathOptions['spawn']>>,
            storage: memoryStorage()
        });

        // An emitter without a listener for it throws here.
        child.emit('error', new Error('spawn EMFILE'));
        child.emit('close');
        expect(await loading).toBeNull();
        expect(shell.waiting()).toBe(false);
    });

    test('Windows has no login shell to ask', async () => {
        const shell = fakeShell();
        expect(await loadLoginPath({ ...shell.options, storage: memoryStorage('{"path":"/usr/bin"}'), platform: 'win32' })).toBeNull();
        expect(shell.waiting()).toBe(false);
    });
});

describe.skipIf(process.platform === 'win32')('a real shell', () => {
    const folder = mkdtempSync(join(tmpdir(), 'login-path-'));

    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    test.skipIf(!existsSync('/bin/bash'))('answers when a Bash profile echoes every command', async () => {
        const shell = join(folder, 'bash');
        writeFileSync(shell, `#!/bin/bash\nPATH="/from/the/profile:$PATH"\ntrap 'echo "$BASH_COMMAND"' DEBUG\neval "$2"\n`, { mode: 0o755 });

        expect(await loadLoginPath({ storage: memoryStorage(), shell })).toStartWith('/from/the/profile:');
    });

    test('answers between what its profile prints, and what it left running holds nothing up', async () => {
        const shell = join(folder, 'shell');
        const file = join(folder, 'login-path.json');
        writeFileSync(shell, '#!/bin/sh\necho welcome\nPATH="/from/the/profile:$PATH"\nsleep 5 &\neval "$2"\n', { mode: 0o755 });

        const path = await loadLoginPath({ storage: fileStorage(file), shell });
        expect(path).toStartWith('/from/the/profile:');
        expect(JSON.parse(fileStorage(file).read() ?? '')).toEqual({ path });
    });
});
