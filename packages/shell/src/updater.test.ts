import { describe, expect, test } from 'bun:test';
import type { AppUpdater } from 'electron-updater';
import type { UpdateState } from './bridge/update.ts';
import { createUpdater, describeUpdateError } from './updater.ts';

function fakeUpdater() {
    const listeners = new Map<string, (...args: never[]) => void>();
    const calls: string[] = [];
    let cancels = 0;

    const fake = {
        autoDownload: true,
        allowPrerelease: undefined as boolean | undefined,
        autoInstallOnAppQuit: true,
        result: null as unknown,
        token: {
            cancel: () => {
                cancels++;
            }
        },
        cancels: () => cancels,
        on: (event: string, listener: (...args: never[]) => void) => {
            listeners.set(event, listener);

            return fake;
        },
        checkForUpdates: async (): Promise<unknown> => {
            calls.push('check');

            return fake.result;
        },
        downloadUpdate: async () => {
            calls.push('download');

            return [];
        },
        quitAndInstall: () => {
            calls.push('install');
        }
    };

    const emit = (event: string, ...args: unknown[]): void => (listeners.get(event) as (...args: unknown[]) => void)(...args);

    return { updater: fake as unknown as AppUpdater, fake, emit, calls };
}

function setup(packaged = true) {
    const fake = fakeUpdater();
    const published: UpdateState[] = [];
    const intervals: { run: () => void; ms: number }[] = [];
    const timeouts: { run: () => void; ms: number }[] = [];
    const logged: string[] = [];
    let beforeChecks = 0;

    const updater = createUpdater({
        currentVersion: '1.0.0',
        packaged,
        load: () => fake.updater,
        publish: (state) => void published.push(state),
        beforeCheck: () => void beforeChecks++,
        log: (message) => void logged.push(message),
        setInterval: (run, ms) => intervals.push({ run, ms }),
        setTimeout: (run, ms) => timeouts.push({ run, ms })
    });

    return { ...fake, updater, published, intervals, timeouts, logged, beforeChecks: () => beforeChecks };
}

describe('createUpdater', () => {
    test('a checkout stays unsupported and never loads the updater', () => {
        let loads = 0;

        const updater = createUpdater({
            currentVersion: '1.0.0',
            packaged: false,
            load: () => {
                loads++;

                return fakeUpdater().updater;
            },
            publish: () => {}
        });

        updater.start();
        expect(updater.state()).toEqual({ status: 'unsupported', currentVersion: '1.0.0' });
        expect(loads).toBe(0);
    });

    test('a packaged app starts idle and downloads nothing until the page says it may', () => {
        const { updater, fake, published } = setup();
        updater.start();
        expect(fake.autoDownload).toBe(false);
        expect(published).toEqual([{ status: 'idle', currentVersion: '1.0.0' }]);
        expect(updater.state().status).toBe('idle');
    });

    test('follows what the updater reports, and publishes every step', () => {
        const { updater, emit, published } = setup();
        updater.start();
        emit('checking-for-update');
        expect(updater.state().status).toBe('checking');
        emit('update-available', { version: '1.1.0' });
        expect(updater.state()).toMatchObject({ status: 'available', version: '1.1.0' });
        emit('download-progress', { percent: 40 });
        expect(updater.state()).toMatchObject({ status: 'downloading', percent: 40 });
        emit('update-downloaded', { version: '1.1.0' });
        expect(updater.state()).toMatchObject({ status: 'ready', version: '1.1.0', percent: 100 });
        expect(published.map((state) => state.status)).toEqual(['idle', 'checking', 'available', 'downloading', 'ready']);
    });

    test('nothing newer clears the version a check saw before', () => {
        const { updater, emit } = setup();
        updater.start();
        emit('update-available', { version: '1.1.0' });
        emit('update-not-available');
        expect(updater.state()).toMatchObject({ status: 'current', version: undefined });
    });

    test('an error keeps only its first line, beside a code the page words', () => {
        const { updater, emit } = setup();
        updater.start();
        emit('error', new Error('HttpError: 500\nset-cookie: secret'));
        expect(updater.state()).toMatchObject({ status: 'error', error: 'HttpError: 500', errorCode: 'failed' });
        emit('error', new Error('404 Not Found\nset-cookie: secret'));
        expect(updater.state()).toMatchObject({ status: 'error', error: '404 Not Found', errorCode: 'no-feed' });
        emit('checking-for-update');
        expect(updater.state()).toMatchObject({ status: 'checking', error: null, errorCode: null });
    });

    describe('a release that is still being built', () => {
        const started = () => {
            const rig = setup();
            rig.updater.start();

            return {
                ...rig,
                unfinished: () => {
                    rig.emit('checking-for-update');
                    rig.emit('error', Object.assign(new Error('Cannot find latest-mac.yml'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }));
                }
            };
        };

        test('is no error, and is checked again after ten minutes', () => {
            const { updater, unfinished, timeouts, calls } = started();
            unfinished();
            expect(updater.state()).toMatchObject({ status: 'current', error: null, errorCode: null });
            expect(timeouts.map((timeout) => timeout.ms)).toEqual([600_000]);
            timeouts[0]!.run();
            expect(calls).toEqual(['check']);
        });

        test('keeps offering the version found before', () => {
            const { updater, emit, unfinished } = started();
            emit('update-available', { version: '1.1.0' });
            unfinished();
            expect(updater.state()).toMatchObject({ status: 'available', version: '1.1.0' });
        });

        test('a check by hand uses up no retry', () => {
            const { updater, unfinished, timeouts } = started();

            for (let i = 0; i < 5; i++) {
                unfinished();
            }

            expect(timeouts).toHaveLength(1);
            expect(updater.state().status).toBe('current');
        });

        test('becomes an error after three retries, until a check succeeds', () => {
            const { updater, emit, unfinished, timeouts } = started();
            unfinished();

            for (let i = 0; i < 3; i++) {
                expect(updater.state().status).toBe('current');
                timeouts[i]!.run();
                unfinished();
            }

            expect(updater.state()).toMatchObject({ status: 'error', error: 'Cannot find latest-mac.yml', errorCode: 'failed' });
            expect(timeouts).toHaveLength(3);
            emit('update-not-available');
            unfinished();
            expect(updater.state().status).toBe('current');
            expect(timeouts).toHaveLength(4);
        });
    });

    test('the first preference starts the hourly check, and a second one starts no second timer', async () => {
        const { updater, fake, intervals, calls, beforeChecks } = setup();
        updater.start();
        updater.configure(true);
        updater.configure(false);
        expect(fake.autoDownload).toBe(false);
        expect(intervals).toHaveLength(1);
        expect(intervals[0]!.ms).toBe(3_600_000);
        intervals[0]!.run();
        await Promise.resolve();
        expect(calls).toEqual(['check']);
        expect(beforeChecks()).toBe(1);
    });

    test('only true turns downloading on', () => {
        const { updater, fake } = setup();
        updater.start();
        updater.configure('yes');
        expect(fake.autoDownload).toBe(false);
        updater.configure(true);
        expect(fake.autoDownload).toBe(true);
    });

    test('a check waits while one runs, a download runs or a build is ready', async () => {
        const { updater, emit, calls } = setup();
        updater.start();

        for (const event of ['checking-for-update', 'download-progress', 'update-downloaded']) {
            emit(event, { version: '1.1.0', percent: 10 });
            await updater.check();
        }

        expect(calls).toEqual([]);
    });

    test('checks, downloads and installs through the updater', async () => {
        const { updater, calls, emit } = setup();
        updater.start();
        await updater.check();
        await updater.download();
        emit('update-downloaded', { version: '1.1.0' });
        expect(updater.install()).toBe(true);
        expect(calls).toEqual(['check', 'download', 'install']);
    });

    test('installs only a build that is ready', () => {
        const { updater, calls } = setup();
        updater.start();
        expect(updater.install()).toBe(false);
        expect(calls).toEqual([]);
    });

    test('says the app is about to quit, and that it stays when the install fails', () => {
        const quits: boolean[] = [];
        const fake = fakeUpdater();

        const updater = createUpdater({
            currentVersion: '1.0.0',
            packaged: true,
            load: () => fake.updater,
            publish: () => {},
            log: () => {},
            onQuit: (quitting) => void quits.push(quitting)
        });

        updater.start();
        fake.emit('update-downloaded', { version: '1.1.0' });
        updater.install();
        expect(quits).toEqual([true]);
        fake.emit('error', new Error('signature mismatch'));
        expect(quits).toEqual([true, false]);
        fake.emit('error', new Error('later'));
        expect(quits).toEqual([true, false]);
        fake.emit('update-downloaded', { version: '1.1.0' });

        fake.fake.quitAndInstall = () => {
            throw new Error('busy');
        };

        expect(updater.install()).toBe(false);
        expect(quits).toEqual([true, false, true, false]);
    });

    test('an install that reports its failure without throwing returns false', () => {
        const { updater, fake, emit } = setup();
        updater.start();
        emit('update-downloaded', { version: '1.1.0' });
        // What a cancelled password prompt on Linux does: `error` from inside the call, which then returns.
        fake.quitAndInstall = () => emit('error', new Error('Command pkexec exited with code 126'));
        expect(updater.install()).toBe(false);
        expect(updater.state().status).toBe('error');
    });

    test.each([
        [undefined, []],
        [true, [true, true]]
    ] as const)('with silentInstall %s, the install asks the updater for %j', (silentInstall, expected) => {
        const fake = fakeUpdater();
        let asked: unknown[] = [];
        fake.fake.quitAndInstall = (...args: unknown[]) => {
            asked = args;
        };
        const updater = createUpdater({
            currentVersion: '1.0.0',
            packaged: true,
            load: () => fake.updater,
            publish: () => undefined,
            setInterval: () => 0,
            ...(silentInstall === undefined ? {} : { silentInstall })
        });
        updater.start();
        fake.emit('update-downloaded', { version: '1.1.0' });
        expect(updater.install()).toBe(true);
        expect(asked).toEqual([...expected]);
    });

    describe('a change of track', () => {
        const started = () => {
            const rig = setup();
            rig.updater.start();

            return {
                ...rig,
                offered: (version: string) => rig.emit('update-available', { version }),
                ready: (version: string) => rig.emit('update-downloaded', { version })
            };
        };

        test.each(['available', 'downloading', 'ready'] as const)('leaving prereleases drops a beta that is %s, and it can no longer install', (status) => {
            const { updater, fake, emit, offered, ready, calls } = started();
            offered('1.1.0-beta.1');

            if (status === 'downloading') {
                emit('download-progress', { percent: 40 });
            }

            if (status === 'ready') {
                ready('1.1.0-beta.1');
            }

            expect(updater.state().status).toBe(status);
            updater.setAllowPrerelease(false);
            expect(fake.allowPrerelease).toBe(false);
            expect(fake.autoInstallOnAppQuit).toBe(false);
            expect(updater.state()).toMatchObject({ status: 'idle', version: undefined });
            expect(updater.install()).toBe(false);
            expect(calls).not.toContain('install');
        });

        test('a download stops, and what it still reports leaves the state alone', async () => {
            const { updater, fake, emit, offered, ready } = started();
            fake.result = { updateInfo: { version: '1.1.0-beta.1' }, cancellationToken: fake.token };
            await updater.check();
            offered('1.1.0-beta.1');
            emit('download-progress', { percent: 40 });
            updater.setAllowPrerelease(false);
            expect(fake.cancels()).toBe(1);
            emit('download-progress', { percent: 60 });
            ready('1.1.0-beta.1');
            expect(updater.state().status).toBe('idle');
            expect(updater.install()).toBe(false);
        });

        test('a check that answers late under the old track cannot offer the beta, and is asked again', async () => {
            const { updater, fake, calls, emit, offered } = started();
            let answer = (): void => undefined;
            fake.checkForUpdates = () => {
                calls.push('check');

                return calls.filter((call) => call === 'check').length > 1
                    ? Promise.resolve(null)
                    : new Promise((resolve) => {
                          answer = () => resolve({ updateInfo: { version: '1.1.0-beta.1' }, cancellationToken: fake.token });
                      });
            };
            const checking = updater.check();
            emit('checking-for-update');
            updater.setAllowPrerelease(false);
            offered('1.1.0-beta.1');
            expect(updater.state().status).toBe('idle');
            answer();
            await checking;
            expect(fake.cancels()).toBeGreaterThan(0);
            expect(calls.filter((call) => call === 'check')).toHaveLength(2);
        });

        test('a repeated check that runs while prereleases go is asked again, also when a beta was offered before', async () => {
            const { updater, fake, calls, emit, offered } = started();
            offered('1.1.0-beta.1');
            let answer = (): void => undefined;

            fake.checkForUpdates = () => {
                calls.push('check');

                return calls.length > 1 ? Promise.resolve(null) : new Promise((resolve) => (answer = () => resolve(null)));
            };

            const checking = updater.check();
            emit('checking-for-update');
            updater.setAllowPrerelease(false);
            expect(updater.state()).toMatchObject({ status: 'idle', version: undefined });
            offered('1.1.0-beta.1');
            answer();
            await checking;
            expect(calls).toEqual(['check', 'check']);
        });

        test('a finished release stays ready when prereleases go, and installs on a quit again after a later download', () => {
            const { updater, fake, offered, ready } = started();
            offered('1.1.0');
            ready('1.1.0');
            updater.setAllowPrerelease(false);
            expect(updater.state()).toMatchObject({ status: 'ready', version: '1.1.0' });
            expect(updater.install()).toBe(true);

            const other = started();
            other.offered('1.1.0-beta.1');
            other.updater.setAllowPrerelease(false);
            expect(other.fake.autoInstallOnAppQuit).toBe(false);
            other.offered('1.1.0');
            other.ready('1.1.0');
            expect(other.fake.autoInstallOnAppQuit).toBe(true);
            expect(fake.allowPrerelease).toBe(false);
        });

        test('following prereleases keeps what runs, offers a beta and asks a running check again', async () => {
            const { updater, fake, calls, emit, offered, ready } = started();
            offered('1.1.0');
            emit('download-progress', { percent: 40 });
            updater.setAllowPrerelease(true);
            expect(fake.allowPrerelease).toBe(true);
            expect(updater.state()).toMatchObject({ status: 'downloading', version: '1.1.0' });
            ready('1.1.0');
            expect(updater.state().status).toBe('ready');

            const fresh = started();
            let answer = (): void => undefined;
            fresh.fake.checkForUpdates = () => {
                fresh.calls.push('check');

                return fresh.calls.length > 1 ? Promise.resolve(null) : new Promise((resolve) => (answer = () => resolve(null)));
            };
            const checking = fresh.updater.check();
            fresh.emit('checking-for-update');
            fresh.updater.setAllowPrerelease(true);
            fresh.emit('update-not-available');
            answer();
            await checking;
            expect(fresh.calls).toHaveLength(2);
            fresh.offered('1.1.0-beta.1');
            expect(fresh.updater.state()).toMatchObject({ status: 'available', version: '1.1.0-beta.1' });
            expect(calls).not.toContain('install');
        });

        test('a choice made before the start reaches the updater', () => {
            const rig = setup();
            rig.updater.setAllowPrerelease(true);
            rig.updater.start();
            expect(rig.fake.allowPrerelease).toBe(true);
        });
    });

    test('before it started, checking, downloading and installing do nothing', async () => {
        const { updater, calls, intervals } = setup();
        updater.configure(true);
        await updater.check();
        await updater.download();
        expect(updater.install()).toBe(false);
        expect(calls).toEqual([]);
        expect(intervals).toEqual([]);
    });

    test('a failed check or download is logged, not thrown', async () => {
        const { updater, fake, logged } = setup();
        updater.start();

        fake.checkForUpdates = async () => {
            throw new Error('offline');
        };

        fake.downloadUpdate = async () => {
            throw new Error('offline');
        };

        await updater.check();
        await updater.download();
        expect(logged).toEqual(['Update check failed', 'Update download failed']);
    });

    test('a download the check started by itself is logged when it fails', async () => {
        const { updater, fake, logged } = setup();
        updater.start();
        updater.configure(true);
        const downloadPromise = Promise.reject(new Error('offline'));
        fake.result = { updateInfo: { version: '1.1.0' }, downloadPromise };
        await updater.check();
        await downloadPromise.catch(() => undefined);
        expect(logged).toEqual(['Update download failed']);
    });

    test('an updater that fails to load leaves the app as it is', () => {
        const published: UpdateState[] = [];
        const logged: string[] = [];

        const updater = createUpdater({
            currentVersion: '1.0.0',
            packaged: true,
            load: () => {
                throw new Error('missing');
            },
            publish: (state) => void published.push(state),
            log: (message) => void logged.push(message)
        });

        updater.start();
        expect(updater.state().status).toBe('unsupported');
        expect(published).toEqual([]);
        expect(logged).toEqual(['The updater did not start']);
    });
});

describe('describeUpdateError', () => {
    test('returns a code and the first line as it was, never a sentence of its own', () => {
        expect(describeUpdateError('')).toEqual({ code: 'failed', detail: null });
        expect(describeUpdateError('404 Not Found\nheaders')).toEqual({ code: 'no-feed', detail: '404 Not Found' });
        expect(describeUpdateError(`${'x'.repeat(250)}\nmore`)).toEqual({ code: 'failed', detail: `${'x'.repeat(200)}…` });
    });
});
