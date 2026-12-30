# @adecore/dev

Development scripts for a repository that builds on ADE CORE. Nothing here ships in an app. The package has no dependencies and runs in Node and Bun.

The first version is not on npm yet.

```sh
bun add --dev @adecore/dev
```

Licensed under FSL-1.1-MIT, see [LICENSE](./LICENSE).

```ts
import { resolve } from 'node:path';
import { checkModuleCycles } from '@adecore/dev/module-cycles';

checkModuleCycles({ root: resolve(import.meta.dirname, '..') });
```

`checkModuleCycles` prints every import cycle between the modules of a git repository and sets a failing exit code when there is one, so it fits in a lint script.

The other entry points are `/link`, which switches a repository between npm and a checkout of ADE CORE, `/electron`, which starts Electron during development, and `/react-compiler`, which names the packages an app compiles itself.

Read the [overview](https://adecore.dev/dev/).
