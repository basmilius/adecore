import { describe, expect, test } from 'bun:test';
import { awaitRelease, npmRegistry, type Registry } from './registry.ts';

describe('awaitRelease', () => {
    function registry(published: Record<string, number>): Registry & { checks: number; pauses: number } {
        const state = { checks: 0, pauses: 0 };

        return Object.assign(state, {
            async has(name: string) {
                state.checks++;

                // A package shows up once the registry was asked this many times about it.
                return (published[name] ?? Infinity) <= state.pauses;
            },
            async pause() {
                state.pauses++;
            }
        });
    }

    test('pauses and asks again until the last package is published', async () => {
        const fake = registry({ '@adecore/ui': 0, '@adecore/plan': 3 });

        await awaitRelease(['@adecore/ui', '@adecore/plan'], '0.24.0', fake);

        expect(fake.pauses).toBe(3);
    });

    test('gives up after the bounded number of tries and names what is missing', async () => {
        const fake = registry({ '@adecore/ui': 0 });

        await expect(awaitRelease(['@adecore/ui', '@adecore/plan'], '0.24.0', fake, 4)).rejects.toThrow(
            '@adecore/plan is not on npm at 0.24.0 after 4 tries. No file was changed.'
        );
        expect(fake.pauses).toBe(3);
    });
});

describe('npmRegistry', () => {
    function npm(tarball: number, versions: string[]): { asked: string[]; registry: Registry } {
        const asked: string[] = [];

        return {
            asked,
            registry: npmRegistry(async (url) => {
                asked.push(url);

                return url.includes('.tgz')
                    ? new Response(null, { status: tarball })
                    : Response.json({ versions: Object.fromEntries(versions.map((version) => [version, {}])) });
            })
        };
    }

    test('never asks for a missing tarball at the same address twice, and leaves the index alone until it is there', async () => {
        const { asked, registry } = npm(404, []);

        expect(await registry.has('@adecore/ui', '0.24.0')).toBe(false);
        expect(await registry.has('@adecore/ui', '0.24.0')).toBe(false);
        expect(new Set(asked).size).toBe(2);
        expect(asked.every((url) => url.startsWith('https://registry.npmjs.org/@adecore/ui/-/ui-0.24.0.tgz?'))).toBe(true);
    });

    test('asks for what an install reads only once npm lists the version', async () => {
        const plain = ['https://registry.npmjs.org/@adecore%2fui', 'https://registry.npmjs.org/@adecore/ui/-/ui-0.24.0.tgz'];
        const behind = npm(200, ['0.23.0']);
        const ready = npm(200, ['0.23.0', '0.24.0']);

        expect(await behind.registry.has('@adecore/ui', '0.24.0')).toBe(false);
        expect(behind.asked.filter((url) => plain.includes(url))).toEqual([]);
        expect(await ready.registry.has('@adecore/ui', '0.24.0')).toBe(true);
        expect(ready.asked.slice(-2)).toEqual(plain);
    });

    test('waits while the tarball an install downloads is still an older 404', async () => {
        const registry = npmRegistry(async (url) =>
            url.includes('.tgz') ? new Response(null, { status: url.includes('?') ? 200 : 404 }) : Response.json({ versions: { '0.24.0': {} } })
        );

        expect(await registry.has('@adecore/ui', '0.24.0')).toBe(false);
    });
});
