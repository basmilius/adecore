import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { drawn } from './drawn-reply.fixture.test';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

const THEME = readFileSync(new URL('../../../../../ui/src/theme.css', import.meta.url), 'utf8');

function tokens(selector: string): Record<string, string> {
    const start = THEME.indexOf(`${selector} {`);
    const block = THEME.slice(start, THEME.indexOf('\n}', start));

    return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((match) => [match[1], match[2]]));
}

function luminance(hex: string): number {
    const [red, green, blue] = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));

    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string): number {
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);

    return (light + 0.05) / (dark + 0.05);
}

function drawnPage(source: string): Document {
    return parseHTML(`<body>${drawn(source)}</body>`).document;
}

test('the muted text token reads at 4.5 to 1 on the block in both themes, which the faint one does not', () => {
    for (const theme of [tokens(':root, [data-theme="light"]'), tokens('[data-theme="dark"]')]) {
        expect(contrast(theme['text-muted'], theme['surface-raised'])).toBeGreaterThanOrEqual(4.5);
        expect(contrast(theme['text-faint'], theme['surface-raised'])).toBeLessThan(4.5);
    }
});

test('the time and description of an event are muted text, never the faint token', () => {
    const document = drawnPage('<Timeline><Event at="14:02" detail="Took the node out">Alert fired</Event><Event at="soon">Rolled back</Event></Timeline>');
    const small = [...document.querySelectorAll('li *')].filter((element) => ['02:02 PM', 'Took the node out', 'soon'].includes(element.textContent ?? ''));
    expect(small).toHaveLength(3);

    for (const element of small) {
        expect(element.className).toContain('text-text-muted');
        expect(element.className).not.toContain('text-text-faint');
    }
});

test('the count under a text field is muted text', () => {
    const document = drawnPage('$q = "abcdefgh"\n<TextField value={$q} maxLength={10}>Name</TextField>');
    expect(document.querySelector('[id$="-count"]')?.className).toContain('text-text-muted');
});

test('the words of a callout are the full text color, and only its title wears the tone', () => {
    const document = drawnPage(
        '<Callout tone="warning" title="Migration needed">Run the migration first.</Callout><Callout tone="danger">Do not deploy.</Callout>'
    );
    const words = [...document.querySelectorAll('div.text-text')].map((element) => element.textContent);
    expect(words.slice(-2)).toEqual(['Warning: Migration neededRun the migration first.', 'Danger: Do not deploy.']);
    expect(document.querySelector('div.font-semibold')?.className).toContain('text-status-needs-you');
});
