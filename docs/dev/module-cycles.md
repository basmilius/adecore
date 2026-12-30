# Module cycles

`checkModuleCycles` finds import cycles between the modules of a git repository. It prints each one and sets a failing exit code, so a lint script stops on it.

## Adding the check

Save this as `scripts/check-module-cycles.ts`:

```ts
import { resolve } from 'node:path';
import { checkModuleCycles } from '@adecore/dev/module-cycles';

checkModuleCycles({ root: resolve(import.meta.dirname, '..') });
```

Then add `bun scripts/check-module-cycles.ts` to the `lint` script in `package.json`. `root`, the root of the git repository, is the only field of `ModuleCycleOptions`.

## What counts as a module

A module is a workspace plus the first folder under its `src`, such as `apps/client/src/chat`. A file directly in `src` is a module by itself. Imports inside one module may go in any direction.

The check reads every `.ts` and `.tsx` file that git tracks, and new ones git does not ignore. It follows:

- relative imports
- imports that start with `@/`, which stand for the `src` of the importing workspace
- imports of another workspace by its name, through the `exports` of its `package.json`

Type-only imports and dynamic imports count too. Imports from tests (`*.test.ts`), stories (`*.stories.*`), declarations (`*.d.ts`), files in a `testing` folder and paths with `test-helpers` in them do not.

## Reading the report

```text
1 module cycle:

  2 modules: apps/client/src/chat, apps/client/src/state
  One way around, cut any of these imports:
    apps/client/src/chat -> apps/client/src/state
      apps/client/src/chat/view.tsx:2 imports '@/state/store'
    apps/client/src/state -> apps/client/src/chat
      apps/client/src/state/store.ts:1 imports '../chat/view'
```

Cut one of the imports it names, or move what both sides need into a module that imports neither. A larger cycle can hold more loops than the one shown, so run the check again afterwards.
