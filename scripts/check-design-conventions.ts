import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { designProblemsIn, type DesignOptions } from '../packages/ui/src/design-conventions.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const packages: { directory: string; options: DesignOptions }[] = [
    {
        directory: 'packages/ui/src',
        options: {
            // These observe modality and held modifiers without binding a shortcut; a pointer drag hears Escape only while it lasts.
            keyListeners: ['ShortcutHints.tsx', 'ShortcutInput.tsx', 'modality.ts', 'pointer-press.ts'],
            // The rules themselves name the utilities they forbid.
            pageExclusions: ['design-conventions.ts'],
            formatterDirectory: 'format/',
            theme: readFileSync(join(ROOT, 'packages/ui/src/theme.css'), 'utf8')
        }
    },
    {
        directory: 'packages/database/src',
        options: {
            pageExclusions: ['protocol/', 'host/', 'testing/'],
            namespace: 'database'
        }
    },
    {
        directory: 'packages/agents-react/src',
        options: {
            // A diagram receives the theme's tokens as the colors the engine computed for them, so it cannot name a token.
            colorExempt: ['chat/ui/MermaidBlock.tsx'],
            // This follows a held Option or Alt to say what the send button does with it, without binding a shortcut.
            keyListeners: ['chat/ui/composer/use-alt-held.ts']
        }
    },
    {
        directory: 'packages/editor-react/src',
        options: {
            // This follows a held Mod key to draw a link under the pointer, without binding a shortcut.
            keyListeners: ['definition-link.ts']
        }
    },
    { directory: 'packages/terminal/src', options: {} },
    { directory: 'packages/charts/src', options: { namespace: 'charts' } }
];

let failures = 0;
for (const { directory, options } of packages) {
    const sources = [...new Glob('**/*.{ts,tsx}').scanSync(join(ROOT, directory))]
        .map((path) => path.replaceAll('\\', '/'))
        .filter((path) => !path.endsWith('.test.ts') && !path.endsWith('.test.tsx'))
        .sort()
        .map((path) => ({ path, text: readFileSync(join(ROOT, directory, path), 'utf8') }));
    for (const { rule, location } of designProblemsIn(sources, options)) {
        console.error(`${directory}/${location}: ${rule}`);
        failures += 1;
    }
}
process.exitCode = failures === 0 ? 0 : 1;
