import { join } from 'node:path';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { AGENTS_LOCALES } from '../packages/agents-react/src/locales.ts';
import charts from '../packages/charts/src/locales/en.ts';
import ui from '../packages/ui/src/locales/en.ts';
import { compileReactSource } from './react-compiler.ts';

// A demo imports a Web Worker the way Vite bundles one; a test renders it without ever starting the worker.
Bun.plugin({
    name: 'vite-worker',
    setup(build) {
        build.onResolve({ filter: /\?worker$/ }, (args) => ({ path: args.path, namespace: 'vite-worker' }));
        build.onLoad({ filter: /.*/, namespace: 'vite-worker' }, () => ({ contents: 'export default class {}', loader: 'js' }));
    }
});

// A test of these packages runs their source the way their `dist` ships it: through the React Compiler.
Bun.plugin({
    name: 'react-compiler',
    setup(build) {
        build.onLoad({ filter: /[\\/]packages[\\/](ui|agents-react|editor-react|terminal|charts)[\\/]src[\\/](?!.*\.test\.tsx?$).*\.tsx?$/ }, async (args) => ({
            contents: await compileReactSource(await Bun.file(args.path).text(), args.path),
            loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts'
        }));
    }
});

// It defines a custom element while it loads. A render test that lends `HTMLElement` to the process without
// `customElements` would otherwise break it for every later test file in the same process.
await import(Bun.resolveSync('@pierre/diffs/react', join(import.meta.dir, '../packages/agents-react')));

const resources: Record<string, object> = { ui, charts, ...(await AGENTS_LOCALES.en!()) };

// Pure label helpers share the same initialized English instance as React render tests.
await i18next.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'ui',
    initAsync: false,
    interpolation: { escapeValue: false },
    resources: { en: resources }
});
