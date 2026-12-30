import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { adecoreEntries, dependenciesOf, isInside, packageStatus, readPackage, resolvedFolder } from './packages.ts';

/* Dependencies that break when a page or process holds two versions of them, though no package lists them as a peer. */
const SHARED_DEPENDENCIES = ['zod', 'zustand'];

function installedVersion(start: string, name: string): string | null {
    for (let folder = start; ; folder = dirname(folder)) {
        const path = join(folder, 'node_modules', name);

        if (existsSync(join(path, 'package.json'))) {
            const manifest = readPackage(path).manifest;

            return manifest.name === name ? (manifest.version ?? null) : null;
        }

        if (dirname(folder) === folder) {
            return null;
        }
    }
}

/* Where a linked package brings another version of a peer or shared dependency than the app installed. */
export function peerVersionDrift(root: string, adecore: string): string[] {
    const warnings = new Map<string, string>();
    const adecoreFolder = resolvedFolder(adecore) ?? resolve(adecore);

    for (const consumer of packageStatus(root, adecore)) {
        if (consumer.mode !== 'local' || consumer.target === null) {
            continue;
        }

        const folders = new Set([consumer.target]);

        // A set also visits what is added while it is walked, once each.
        for (const folder of folders) {
            const { manifest } = readPackage(folder);
            const shared = SHARED_DEPENDENCIES.filter((name) => manifest.dependencies?.[name]);

            for (const name of new Set([...Object.keys(manifest.peerDependencies ?? {}), ...shared])) {
                if (name.startsWith('@adecore/')) {
                    continue;
                }

                const local = installedVersion(folder, name);
                const installed = installedVersion(join(root, consumer.workspace), name);

                if (local && installed && local !== installed) {
                    const scope = name === 'electron' ? ' (types; runtime is external)' : '';

                    // Several packages may declare one peer, which is one thing to align.
                    warnings.set(
                        `${consumer.workspace}:${name}:${installed}:${local}`,
                        `${consumer.workspace}: ${name} is ${installed} in this repository and ${local} in ADE CORE via ${manifest.name}${scope}. Align versions if this affects the consumer.`
                    );
                }
            }

            for (const [name] of adecoreEntries(dependenciesOf(manifest, true))) {
                const target = resolvedFolder(join(folder, 'node_modules', name));

                if (target && isInside(adecoreFolder, target)) {
                    folders.add(target);
                }
            }
        }
    }

    return [...warnings.values()];
}
