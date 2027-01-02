# Linking a checkout

`runLinkCommand` switches the `@adecore/*` packages of a repository between npm and a local checkout of ADE CORE, and moves all of them to another release at once. It changes the links an install put in `node_modules`, so a switch leaves every manifest and `bun.lock` as they were.

## Setting it up

Save this as `scripts/adecore.ts`:

```ts
import { resolve } from 'node:path';
import { runLinkCommand } from '@adecore/dev/link';

await runLinkCommand({ root: resolve(import.meta.dirname, '..') });
```

Add the scripts to the root `package.json`. The messages of the command use these names:

```json
{
    "scripts": {
        "adecore:link": "bun scripts/adecore.ts link",
        "adecore:npm": "bun scripts/adecore.ts npm",
        "adecore:status": "bun scripts/adecore.ts status",
        "adecore:check": "bun scripts/adecore.ts check",
        "adecore:bump": "bun scripts/adecore.ts bump"
    }
}
```

The repository needs Bun with isolated installs, which give each workspace links of its own. Set `linker = "isolated"` under `[install]` in `bunfig.toml`. `check` and `bump` also expect every version in the catalog, `workspaces.catalog` in the root `package.json`, with `"catalog:"` in the manifests that use it.

## The commands

| Command | What it does |
| --- | --- |
| `link` | Points every workspace at the checkout in `../adecore`, or in `ADECORE_PATH` |
| `npm` | Goes back to the versions in the lockfile; the checkout may be gone |
| `status` | Names the source of every package. Fails on a missing package or a mix; `--npm` also fails on a link, `--brief` prints one line |
| `check` | Fails when a manifest pins a version outside the catalog |
| `bump <version>` | Waits until npm has every package at that version, writes the catalog and installs |

Run `bun install` in the checkout before the first link. Restart what is running after a switch. `status --brief` in front of your `dev` script stops it on a half-linked repository.

`bump` waits up to ten minutes for a release that is still on its way. It refuses a linked repository. When the install fails, it puts the manifests and the lockfile back.

## Options

`LinkOptions` has two fields:

| Option | Type | |
| --- | --- | --- |
| `root` | `string` | The root of the repository, with its `package.json` and `bun.lock` |
| `catalogCopies` | `readonly string[]`, optional | Other manifests, relative to the root, that hold a copy of the catalog, such as the one a container image installs from. `check` compares them with the root and `bump` writes them too |

`runLinkCommand` takes its arguments from the process, or from a second parameter.

## When a link or an install breaks

`link` never links `@adecore/dev` itself. Unfinished work in the checkout can then not break the command that takes you back. It stays on npm at the version in the catalog. When a workspace misses it, has another version or has it linked by hand, `status` calls that a mix and `link` changes nothing. `adecore:npm` repairs it, after which you can link again.

A link that fails puts the previous links back. One that is killed halfway leaves a mix. `adecore:status` says so, `adecore:link` finishes it and `adecore:npm` undoes it.

When a command stops because it cannot find `@adecore/dev`, run `bun install --frozen-lockfile` once, which also takes every package back to npm.

An install does not look inside a package that is there, so when a file in one is missing, run `bun install --force`.

To try a change to the command itself, import `runLinkCommand` from the checkout in a throwaway repository.
