import { setTimeout as sleep } from 'node:timers/promises';

const REGISTRY = 'https://registry.npmjs.org';

// npm validates a publish for up to about five minutes before it serves the tarball.
const REGISTRY_TRIES = 60;
const REGISTRY_PAUSE_MS = 10_000;

// What Bun sends, since the CDN may keep an answer per kind.
const INDEX_ACCEPT = 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*';

export interface Registry {
    has(name: string, version: string): Promise<boolean>;
    pause(): Promise<void>;
}

export type RegistryRequest = (url: string, init: RequestInit) => Promise<Response>;

export function npmRegistry(request: RegistryRequest = fetch): Registry {
    const answers = async (url: string): Promise<boolean> => (await request(url, { method: 'HEAD' })).status === 200;

    const indexLists = async (name: string, version: string, query = ''): Promise<boolean> => {
        const index = await request(`${REGISTRY}/${name.replace('/', '%2f')}${query}`, { headers: { accept: INDEX_ACCEPT } });
        const { versions } = (await index.json()) as { versions?: Record<string, unknown> };

        return versions !== undefined && version in versions;
    };

    return {
        async has(name, version) {
            const short = name.slice('@adecore/'.length);

            try {
                // The CDN keeps an answer for five minutes, a 404 included, so every ask has an address of its own.
                const fresh = `?ask=${crypto.randomUUID()}`;
                const tarball = `${REGISTRY}/${name}/-/${short}-${version}.tgz`;

                if (!(await answers(`${tarball}${fresh}`)) || !(await indexLists(name, version, fresh))) {
                    return false;
                }

                // What `bun install` reads comes only now that npm itself has both, or these asks would be what caches the old answer.
                return (await indexLists(name, version)) && (await answers(tarball));
            } catch {
                // A network hiccup counts as not there yet; the tries bound the wait.
                return false;
            }
        },
        pause: () => sleep(REGISTRY_PAUSE_MS)
    };
}

/* A release is on npm one package at a time, and an install in between would leave node_modules half bumped. */
export async function awaitRelease(names: readonly string[], version: string, registry: Registry, tries = REGISTRY_TRIES): Promise<void> {
    let missing = names;

    for (let attempt = 1; ; attempt++) {
        const found = await Promise.all(missing.map((name) => registry.has(name, version)));

        missing = missing.filter((_, i) => !found[i]);

        if (missing.length === 0) {
            return;
        }

        if (attempt >= tries) {
            throw new Error(`${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on npm at ${version} after ${tries} tries. No file was changed.`);
        }

        await registry.pause();
    }
}
