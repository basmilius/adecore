import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { treeRowStyle } from './tree/style.ts';

const THEME = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');
const EDITOR = readFileSync(new URL('../../editor-react/src/editor-react.css', import.meta.url), 'utf8');
const CHAT = readFileSync(new URL('../../agents-react/src/theme.css', import.meta.url), 'utf8');

/* The declarations of the last block that starts with the selector, without its comments. */
function block(css: string, selector: string): string {
    const start = css.lastIndexOf(`${selector} {`);

    return css.slice(start, css.indexOf('\n}', start)).replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('a theme scope inside another', () => {
    test('resolves every token the light rule derives, since a nested dark scope would inherit the light result', () => {
        const light = block(THEME, ':root, [data-theme="light"]');
        const dark = block(THEME, '[data-theme="dark"]');
        const derived = [...light.matchAll(/^\s*(--[\w-]+):[^;]*var\(/gm)].map((match) => match[1]!);

        expect(derived.length).toBeGreaterThan(0);
        expect(derived.filter((token) => !dark.includes(`${token}:`))).toEqual([]);
    });

    test('draws its text in its own side, since a color inherits as the value the window resolved', () => {
        // In the base layer, so a text utility on the scope's element still wins.
        expect(THEME).toMatch(/@layer base \{[^@]*\n {4}\[data-theme\] \{\n {8}color: var\(--text\);\n {4}\}/);
    });
});

describe('the looping animations of work in progress', () => {
    test('all step every fifteenth of a second, since a step between those of another is a frame of its own', () => {
        const stepped = /([\w-]+) (?:calc\((\d+)s \/ (\d+)\)|([\d.]+)s) steps\((\d+)\) infinite/g;

        const intervals = [...`${THEME}${CHAT}`.matchAll(stepped)].map(([, name, dividend, divisor, seconds, steps]) => {
            const duration = seconds === undefined ? Number(dividend) / Number(divisor) : Number(seconds);

            return { name, perSecond: Math.round((Number(steps) / duration) * 100) / 100 };
        });

        expect(new Set(intervals.map((entry) => entry.name))).toEqual(new Set(['spin', 'spinner-turn', 'spinner-precess', 'chat-shine']));
        expect(intervals.filter((entry) => entry.perSecond !== 15)).toEqual([]);
    });
});

describe('the accent as text and as a focus ring', () => {
    test('is the accent itself in both themes until an app sets it', () => {
        expect(block(THEME, ':root, [data-theme="light"]')).toContain('--accent-on-surface: var(--accent);');
        expect(block(THEME, '[data-theme="dark"]')).toContain('--accent-on-surface: var(--accent);');
    });

    test('moves text-accent onto it while the fills keep the exact accent', () => {
        const mapping = block(THEME, '@theme inline');

        expect(mapping).toContain('--text-color-accent: var(--accent-on-surface);');
        expect(mapping).toContain('--color-accent: var(--accent);');
        expect(mapping).toContain('--color-accent-on-surface: var(--accent-on-surface);');
    });

    test('draws every focus outline of the theme in it', () => {
        const outlines = [...THEME.matchAll(/(\S+:focus-visible[^{]*|\.focus-ring-within:has\([^{]*)\{[^}]*outline:\s*2px solid ([^;]+);/g)];

        expect(outlines.length).toBeGreaterThanOrEqual(4);
        expect(outlines.map((match) => match[2])).toEqual(outlines.map(() => 'var(--accent-on-surface)'));
        expect(THEME).toContain('--trees-focus-ring-color-override: var(--accent-on-surface);');
    });

    test('draws the outline of a tree row and of the editor panel in it', () => {
        expect(treeRowStyle('.row')).toContain('outline: 2px solid var(--accent-on-surface);');
        expect(EDITOR).toContain('outline: 2px solid var(--accent-on-surface);');
    });
});
