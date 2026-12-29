import { afterEach, describe, expect, jest, test } from 'bun:test';
import { join } from 'node:path';
import { ChatChild, killProcessTree, LineSplitter, readStreamLines, spawnChatProcess, StreamTail, type ChatSpawnOptions } from './chat-process.ts';

/* A process that only records what it is told, and exits when the test says so. */
function fakeChild(onExit: (exitCode: number | null, stderr: string | null) => void = () => undefined) {
    const signals: string[] = [];

    let exit: ChatSpawnOptions['onExit'] = () => undefined;

    let stderr: ReadableStreamDefaultController<Uint8Array> | null = null;

    const child = new ChatChild({
        command: ['cli'],
        cwd: '/',
        env: {},
        spawn: (options) => {
            exit = options.onExit;

            return {
                pid: 4242,
                stdin: { write: () => 0, flush: () => 0, end: () => 0 },
                stdout: new ReadableStream<Uint8Array>(),
                stderr: new ReadableStream<Uint8Array>({
                    start: (controller) => {
                        stderr = controller;
                    }
                }),
                kill: (signal) => {
                    signals.push(signal);
                }
            };
        },
        onExit
    });

    return {
        child,
        signals,
        say: (text: string) => stderr?.enqueue(new TextEncoder().encode(text)),
        exit: (code: number | null) => {
            stderr?.close();
            exit(code);
        }
    };
}

afterEach(() => {
    jest.useRealTimers();
});

describe('spawnChatProcess', () => {
    test('says whether the folder, the command or the right to run it is missing', () => {
        const start = (command: string, cwd: string) => () => spawnChatProcess({ command: [command], cwd, env: {}, onExit: () => undefined });

        const missing = join(import.meta.dir, 'missing');
        expect(start(process.execPath, missing)).toThrow(`Could not start ${process.execPath}: the folder ${missing} does not exist`);
        expect(start(missing, import.meta.dir)).toThrow(`Could not start ${missing}: no such executable`);

        if (process.platform !== 'win32') {
            expect(start(import.meta.path, import.meta.dir)).toThrow(`Could not start ${import.meta.path}: the system refused to run it`);
        }
    });
});

describe('ChatChild', () => {
    test.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGKILL'] as const)(
        'reports %s from a real process after the existing stderr argument',
        async (signal) => {
            const reported = new Promise<unknown[]>((resolve) => {
                new ChatChild({
                    command: [process.execPath, '-e', `process.kill(process.pid, '${signal}');`],
                    cwd: process.cwd(),
                    env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
                    onExit: (...args) => resolve(args)
                });
            });

            expect(await reported).toEqual([null, null, signal]);
        }
    );

    test('ending sends the group a SIGTERM at once and a SIGKILL after the grace, even when the CLI left in between', async () => {
        jest.useFakeTimers();
        const { child, signals, exit } = fakeChild();
        const ended = child.end();
        expect(signals).toEqual(['SIGTERM']);
        exit(null);
        await ended;
        jest.advanceTimersByTime(1999);
        expect(signals).toEqual(['SIGTERM']);
        jest.advanceTimersByTime(1);
        expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    });

    test('a CLI that does not leave is sent the SIGKILL, and only then does the end settle', async () => {
        jest.useFakeTimers();
        const { child, signals } = fakeChild();
        let settled = false;

        void child.end().then(() => {
            settled = true;
        });

        expect(child.end()).toBe(child.end());
        jest.advanceTimersByTime(2000);
        await child.end();
        expect(settled).toBe(true);
        expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    });

    test('a CLI whose input closed gets the grace to leave on its own before anything is sent', () => {
        jest.useFakeTimers();
        const quiet = fakeChild();
        quiet.child.endAfterGrace();
        jest.advanceTimersByTime(2999);
        expect(quiet.signals).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(quiet.signals).toEqual(['SIGTERM']);

        const leaving = fakeChild();
        leaving.child.endAfterGrace();
        leaving.exit(0);
        jest.advanceTimersByTime(10_000);
        expect(leaving.signals).toEqual([]);
    });

    test('an exit with an error code carries the last lines of stderr, a clean one none', async () => {
        const report = () => {
            let heard: (exit: [number | null, string | null, string | null | undefined]) => void = () => undefined;

            const exit = new Promise<[number | null, string | null, string | null | undefined]>((resolve) => {
                heard = resolve;
            });

            return { exit, onExit: (code: number | null, stderr: string | null, signal?: string | null) => heard([code, stderr, signal]) };
        };

        const crashReport = report();
        const crashed = fakeChild(crashReport.onExit);
        crashed.say('loading\n'.repeat(50));
        crashed.say('Error: no key\n  at main\n');
        crashed.exit(1);
        expect(await crashReport.exit).toEqual([1, `${'loading\n'.repeat(8)}Error: no key\n  at main`, null]);

        const cleanReport = report();
        const clean = fakeChild(cleanReport.onExit);
        clean.say('bye\n');
        clean.exit(0);
        expect(await cleanReport.exit).toEqual([0, null, null]);
    });
});

describe('killProcessTree', () => {
    test.each(['SIGTERM', 'SIGKILL'] as const)('sends %s to the process group on a platform that has one', (signal) => {
        const signaled: Array<[number, string]> = [];
        const started: string[][] = [];

        killProcessTree(4242, signal, {
            platform: 'darwin',
            kill: (pid, sent) => signaled.push([pid, sent]),
            run: (command) => started.push(command)
        });

        expect(signaled).toEqual([[-4242, signal]]);
        expect(started).toEqual([]);
    });

    test('ends the whole tree with taskkill on Windows, which has no process groups', () => {
        const signaled: Array<[number, string]> = [];
        const started: string[][] = [];

        for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
            killProcessTree(4242, signal, {
                platform: 'win32',
                kill: (pid, sent) => signaled.push([pid, sent]),
                run: (command) => started.push(command)
            });
        }

        expect(signaled).toEqual([]);
        expect(started).toEqual([
            ['taskkill', '/pid', '4242', '/t', '/f'],
            ['taskkill', '/pid', '4242', '/t', '/f']
        ]);
    });

    test('a group that is already gone is no error', () => {
        expect(() =>
            killProcessTree(4242, 'SIGKILL', {
                platform: 'linux',
                kill: () => {
                    throw Object.assign(new Error('gone'), { code: 'ESRCH' });
                },
                run: () => undefined
            })
        ).not.toThrow();
    });
});

describe('StreamTail', () => {
    const tailOf = async (...chunks: string[]): Promise<string | null> => {
        const tail = new StreamTail(
            new ReadableStream<Uint8Array>({
                start: (controller) => {
                    for (const chunk of chunks) {
                        controller.enqueue(new TextEncoder().encode(chunk));
                    }

                    controller.close();
                }
            })
        );
        await tail.done;

        return tail.lines();
    };

    test('keeps the last lines of a long stream', async () => {
        const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);

        expect(await tailOf(`${lines.join('\n')}\n\n`)).toBe(lines.slice(-10).join('\n'));
        expect(await tailOf('first li', 'ne\nsec', 'ond')).toBe('first line\nsecond');
    });

    test('keeps the start of a line that is too long for a note, also with a line after it', async () => {
        const long = `Error: refused${'x'.repeat(100_000)}`;

        expect(await tailOf(long.slice(0, 5000), long.slice(5000))).toBe(long.slice(0, 2000));
        expect(await tailOf(`before\n${long}\nat main\n`)).toBe(`${long.slice(0, 1992)}\nat main`);
    });

    test('keeps an error printed over a line the CLI kept redrawing', async () => {
        const progress = Array.from({ length: 1000 }, (_, i) => `working ${i}\r`).join('');
        const told = await tailOf(progress, 'Error: refused\n');

        expect(told).toEndWith('\nError: refused');
        expect(told!.split('\n')).toHaveLength(10);
    });

    test('takes a carriage return with its line feed as one line break, also over two chunks', async () => {
        expect(await tailOf('first\r\nsecond\r', '\nthird\r\n')).toBe('first\nsecond\nthird');
    });

    test('says nothing for a stream of only whitespace', async () => {
        const tail = new StreamTail(
            new ReadableStream<Uint8Array>({
                start: (controller) => {
                    controller.enqueue(new TextEncoder().encode('\n  \n'));
                    controller.close();
                }
            })
        );

        await tail.done;
        expect(tail.lines()).toBeNull();
    });
});

describe('LineSplitter', () => {
    const split = (max?: number) => {
        const lines: string[] = [];
        let overflows = 0;

        const splitter = new LineSplitter(
            (line) => lines.push(line),
            () => {
                overflows += 1;
                lines.push('<dropped>');
            },
            max
        );

        return { splitter, lines, overflows: () => overflows };
    };

    test('joins a line that came over several chunks and hands on what ends without a line break', () => {
        const { splitter, lines } = split();

        for (const chunk of ['{"a"', ':1}\n{"b":', '2}\n\n', '{"c":3}']) {
            splitter.push(chunk);
        }

        expect(lines).toEqual(['{"a":1}', '{"b":2}', '']);
        splitter.end();
        expect(lines).toEqual(['{"a":1}', '{"b":2}', '', '{"c":3}']);
    });

    test('searches every character once, however many chunks a line takes', () => {
        const { splitter, lines } = split();
        let scanned = 0;

        // A chunk that counts what is searched in it; the splitter searches nothing but the chunks it is handed.
        const counted = (text: string): string =>
            ({
                length: text.length,
                slice: (start?: number, end?: number) => text.slice(start, end),
                indexOf: (search: string, position = 0) => {
                    scanned += text.length - position;

                    return text.indexOf(search, position);
                }
            }) as unknown as string;

        const chunk = 'x'.repeat(64 * 1024);

        for (let i = 0; i < 80; i++) {
            splitter.push(counted(chunk));
        }

        splitter.push(counted('\n'));
        expect(lines.map((line) => line.length)).toEqual([80 * chunk.length]);
        expect(scanned).toBe(80 * chunk.length + 1);
    });

    test('drops a line past the limit whole, says so once, and reads on from the next line', () => {
        const { splitter, lines, overflows } = split(10);
        splitter.push('{"fits":1}\n0123456');
        splitter.push('789abcdef');
        splitter.push('ghij\n{"next":2}\n');
        splitter.push('0123456789abc');
        splitter.end();
        expect(lines).toEqual(['{"fits":1}', '<dropped>', '{"next":2}', '<dropped>']);
        expect(overflows()).toBe(2);
    });
});

describe('readStreamLines', () => {
    // One chunk per read, so a failure comes after the chunks before it rather than in place of them.
    const streamOf = (chunks: Uint8Array[], failure?: Error) => {
        const left = [...chunks];

        return new ReadableStream<Uint8Array>({
            pull(controller) {
                const chunk = left.shift();

                if (chunk !== undefined) {
                    controller.enqueue(chunk);
                } else if (failure) {
                    controller.error(failure);
                } else {
                    controller.close();
                }
            }
        });
    };

    test('reads a frame split over several chunks, inside a character too, as one line', async () => {
        const bytes = new TextEncoder().encode('{"text":"Übersicht"}\n{"done":true}');
        // Cut between the two bytes of the Ü and inside the second frame.
        const chunks = [bytes.slice(0, 9), bytes.slice(9, 10), bytes.slice(10, 25), bytes.slice(25)];
        const lines: string[] = [];

        await readStreamLines(
            streamOf(chunks),
            (line) => lines.push(line),
            () => lines.push('<dropped>')
        );

        expect(lines).toEqual(['{"text":"Übersicht"}', '{"done":true}']);
    });

    test('rejects a read that failed, after the lines that came before it', async () => {
        const lines: string[] = [];

        const read = readStreamLines(
            streamOf([new TextEncoder().encode('{"a":1}\n{"b"')], new Error('pipe closed')),
            (line) => lines.push(line),
            () => undefined
        );

        await expect(read).rejects.toThrow('pipe closed');
        expect(lines).toEqual(['{"a":1}']);
    });

    test('drops a frame past the limit and reads on', async () => {
        const lines: string[] = [];
        let overflows = 0;

        await readStreamLines(
            streamOf([new TextEncoder().encode('0123456789abc\n{"ok":1}\n')]),
            (line) => lines.push(line),
            () => {
                overflows += 1;
            },
            10
        );

        expect(lines).toEqual(['{"ok":1}']);
        expect(overflows).toBe(1);
    });
});
