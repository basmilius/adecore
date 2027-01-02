# React Compiler

The packages with React views (UI, Charts, Terminal, Agent views and Editor views) ship a `dist` built with the [React Compiler](https://react.dev/learn/react-compiler), so their components and hooks memoize themselves. The compiled code imports `react/compiler-runtime`, which comes with React 19.

## Reading the sources

The `source` condition serves uncompiled TypeScript, which has no hand-written `useMemo` or `useCallback`. Without the compiler the views still work, but redraw whenever their parent does.

To keep the memoization in Vite, install `@vitejs/plugin-react` and `oxc-transform-react` as development dependencies. Include your app and the ADE CORE sources in the React plugin. The native compiler skips `node_modules` by default, so set `sources` as well.

```ts
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { normalizePath } from 'vite';

const app = normalizePath(fileURLToPath(new URL('./src/', import.meta.url)));

const packages = /\/(?:node_modules\/@adecore|adecore\/packages)\/(?:ui|charts|terminal|agents-react|editor-react)\/src\/.*\.tsx?$/;

react({
    include: [`${app}**/*.{ts,tsx}`, packages],
    exclude: /\.test\.tsx?$/,
    compiler: { target: '19', sources: [''] }
});
```

Here `sources: ['']` lets the plugin's filters select the files. Adjust the paths to match your app and package manager. [`@adecore/dev/react-compiler`](/dev/react-compiler) holds the list and the pattern. A production build without the `source` condition uses the compiled `dist`.

## What stays uncompiled

A function that starts with `'use no memo'` stays uncompiled, in `dist` too. So does one the compiler cannot prove safe.
