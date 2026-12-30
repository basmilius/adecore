# React packages

`@adecore/dev/react-compiler` names the packages that hold React views. An app that reads their sources [runs the React Compiler](/guide/react-compiler) over them itself, and needs that list twice: for the compiler, and to keep Vite from pre-bundling them.

```ts
import { fileURLToPath } from 'node:url';
import { REACT_PACKAGE_SOURCES, REACT_PACKAGES } from '@adecore/dev/react-compiler';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, normalizePath } from 'vite';

const app = normalizePath(fileURLToPath(new URL('./src/', import.meta.url)));

export default defineConfig({
    resolve: {
        conditions: ['source', ...defaultClientConditions]
    },
    plugins: [
        react({
            include: [`${app}**/*.{ts,tsx}`, REACT_PACKAGE_SOURCES],
            exclude: /\.test\.tsx?$/,
            compiler: { target: '19', sources: [''] }
        })
    ],
    optimizeDeps: {
        exclude: [...REACT_PACKAGES]
    }
});
```

- `REACT_PACKAGES` lists the names. Vite ignores the ones your app does not install.
- `REACT_PACKAGE_SOURCES` matches their `.ts` and `.tsx` files, from npm or from a linked checkout, on every platform. The folder of the checkout has to start with `adecore`.

The `source` condition makes Vite read those files, so a linked checkout needs no build.

The compiler, its options and what else you exclude stay in your own config.
