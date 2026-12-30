import { describe, expect, test } from 'bun:test';
import { block } from './block.fixture.test.ts';
import { UI_ANNOUNCED } from './catalog.ts';
import { compileUi, compileUiBlock, UI_REPLY_LIMITS, uiMayDraw } from './compiler.ts';
import type { UiNode } from './protocol.ts';
import { evaluateUiBlock } from './runtime.ts';
import { uiReferenceText, uiSessionNote } from './text.ts';

function shape(nodes: readonly UiNode[]): unknown[] {
    return nodes.map((node) =>
        node.type === '$text' ? String(node.props.text).trim() : node.children.length === 0 ? node.type : [node.type, ...shape(node.children)]
    );
}

describe('angle brackets in words', () => {
    test.each(['Array<string>', 'Map<string, number>', 'Promise<Report>', 'a < b and b > c', '5<6'])('keeps %s as text', (words) => {
        const compiled = block(`<Callout tone="info">Returns ${words} from the station.</Callout>`);
        expect(compiled.diagnostics).toEqual([]);
        expect(shape(compiled.nodes)).toEqual([['Callout', `Returns ${words} from the station.`]]);
    });

    test('still reads a component right behind a word, and still reports one nobody has', () => {
        expect(shape(block('Tests<Tag>passed</Tag>').nodes)).toEqual(['Tests', ['Tag', 'passed']]);
        expect(block('<Gizmo size={2}/>').diagnostics.map((item) => item.code)).toEqual(['unknown_component']);
        expect(block('<gizmo>Dial</gizmo>').diagnostics.map((item) => item.code)).toEqual(['unknown_component']);
    });
});

describe('a Section without its Sections', () => {
    test('stands in one, with the ones next to it, and tells only the agent', () => {
        const compiled = block('<Summary>Done</Summary>\n<Section title="One">First</Section>\n<Section title="Two">Second</Section>\n<Tag>new</Tag>');
        expect(shape(compiled.nodes)).toEqual([
            ['Summary', 'Done'],
            ['Sections', ['Section', 'First'], ['Section', 'Second']],
            ['Tag', 'new']
        ]);
        expect(compiled.diagnostics.map((item) => [item.code, item.severity])).toEqual([['gathered_component', 'warning']]);
    });

    test('also inside a Tab, and never around a Section that has its own', () => {
        expect(shape(block('<Tabs><Tab title="A"><Section title="One">First</Section></Tab></Tabs>').nodes)).toEqual([
            ['Tabs', ['Tab', ['Sections', ['Section', 'First']]]]
        ]);
        expect(block('<Sections><Section title="One">First</Section></Sections>').diagnostics).toEqual([]);
    });
});

describe('Markdown in a block', () => {
    test('a table becomes a Table whose cells read as written', () => {
        const compiled = block(
            '<Summary>Measured</Summary>\n\n| Line | Before |\n|---|--:|\n| **Bad** wifi | 6,3 |\n| `fiber` \\| [slow](https://example.com) | 174.9 |\n\nMore text.'
        );
        expect(compiled.diagnostics).toEqual([]);
        const [, table, text] = compiled.nodes;
        expect(table!.type).toBe('Table');
        expect(table!.children.map((column) => column.props.title)).toEqual(['Line', 'Before']);
        expect(table!.props.rows).toEqual([
            { c1: 'Bad wifi', c2: '6,3' },
            { c1: 'fiber | slow', c2: '174.9' }
        ]);
        expect(String(text!.props.text).trim()).toBe('More text.');
    });

    test('a table ends where a list starts, however many pipes its lines have', () => {
        const compiled = block('| Name | Size |\n|---|---|\n| One | 1 |\n- [ ] Run `bun test | tee log`\n');
        expect(compiled.nodes[0]!.props.rows).toHaveLength(1);
        expect(shape(compiled.nodes.slice(1))).toEqual([['Steps', ['Step', 'Run `bun test | tee log`']]]);
    });

    test('a list of tasks becomes Steps', () => {
        const compiled = block('What is left:\n- [x] Switch from **wifi**\n- [ ] Windows\n');
        expect(shape(compiled.nodes)).toEqual(['What is left:', ['Steps', ['Step', 'Switch from **wifi**'], ['Step', 'Windows']]]);
        expect(compiled.nodes[1]!.children.map((step) => step.props.state)).toEqual(['done', 'pending']);
    });

    test('grows a row at a time, on the same node', () => {
        const source = '| Line | Before |\n|---|---|\n| Wifi | 6 |\n| Fiber | 174 |\n';
        const early = block(source.slice(0, source.indexOf('| Fiber')), false).nodes[0]!;
        const late = block(source).nodes[0]!;
        expect([early.id, (early.props.rows as unknown[]).length]).toEqual([late.id, 1]);
        expect((late.props.rows as unknown[]).length).toBe(2);
    });

    test('leaves a line with a bar in it, and Markdown inside a component that takes words, alone', () => {
        expect(shape(block('left | right').nodes)).toEqual(['left | right']);
        expect(shape(block('<Callout tone="info">- [x] Done</Callout>').nodes)).toEqual([['Callout', '- [x] Done']]);
    });

    test('a list or a table too large to draw stays its text, and the rest of the block still draws', () => {
        const list = '- [ ] Task\n'.repeat(400);
        const wide = `${'|a'.repeat(4000)}|\n${'|-'.repeat(4000)}|\n${'|\n'.repeat(16_000)}`;

        for (const written of [list, wide]) {
            const compiled = block(`<Summary>Left</Summary>\n${written}\n<Callout tone="info">Later</Callout>`);
            expect(compiled.diagnostics).toEqual([]);
            expect(compiled.nodes.map((node) => node.type).filter((type) => type !== '$text')).toEqual(['Summary', 'Callout']);
            expect(compiled.fallback).toContain(written.trim());
        }
    });

    test.each([
        ['a table of more values than a block may read', `| A | B | C |\n|---|---|---|\n${'| a | b | c |\n'.repeat(501)}`],
        ['a list that leaves no node for the words around it', `before\n${'- [ ] a\n'.repeat(252)}after\n`],
        ['a table whose titles alone cost too much', `${'| a '.repeat(350)}|\n${'|---'.repeat(350)}|\n${`${'| b '.repeat(350)}|\n`.repeat(4)}`],
        ['two tables that only fit apart', `${`| A | B | C |\n|---|---|---|\n${'| a | b | c |\n'.repeat(300)}\n`.repeat(2)}`]
    ])('%s takes nothing else with it, compiled or drawn', (_name, written) => {
        const compiled = block(`<Summary>Left</Summary>\n${written}<Callout tone="info">Later</Callout>`);
        const drawn = evaluateUiBlock(compiled);
        expect([...compiled.diagnostics, ...drawn.diagnostics]).toEqual([]);
        expect(drawn.nodes.map((node) => node.type)).toEqual(expect.arrayContaining(['Summary', '$text', 'Callout']));
    });

    test('a table with a cell longer than a value may be stays its text', () => {
        const compiled = block(`<Summary>Left</Summary>\n| A |\n|---|\n| ${'x'.repeat(17_000)} |\n<Callout tone="info">Later</Callout>`);
        expect(compiled.diagnostics).toEqual([]);
        expect(compiled.nodes.map((node) => node.type).filter((type) => type !== '$text')).toEqual(['Summary', 'Callout']);
        expect(evaluateUiBlock(compiled).nodes.at(-1)).toMatchObject({ type: 'Callout' });
    });

    test('a table as long as a reply writes one is drawn whole', () => {
        const compiled = block(`| Name | Size | Note |\n|---|---|---|\n${'| something | 12 KB | nothing to add |\n'.repeat(300)}`);
        const drawn = evaluateUiBlock(compiled);
        expect([...compiled.diagnostics, ...drawn.diagnostics]).toEqual([]);
        expect(drawn.nodes[0]!.props.rows).toHaveLength(300);
    });

    test('Sections made around loose ones count as nodes', () => {
        const source = '<Section title="A">x</Section>\n<Callout tone="info">y</Callout>\n'.repeat(3);
        expect(compileUiBlock(source, { id: 'b', final: true, limits: { nodes: 14 } }).diagnostics.map(({ code }) => code)).toContain('budget_exceeded');
        expect(compileUiBlock(source, { id: 'b', final: true }).nodes.filter((node) => node.type === 'Sections')).toHaveLength(3);
    });
});

describe('Markdown images of an attachment', () => {
    const compile = (text: string) => compileUi(text, { id: 'm1', final: true, latestAttachment: 'att_9' });

    test('one becomes an Image between its text, with its words as caption', () => {
        const text = 'Before.\n\n![The settings](attachment:att_1)\n\nAfter.';
        const [found, ...rest] = compile(text);
        expect(rest).toEqual([]);
        expect(text.slice(found!.start, found!.end)).toBe('![The settings](attachment:att_1)\n');
        expect(found!.nodes[0]!.props).toEqual({ attachment: 'att_1', alt: 'The settings' });
        expect(found!.fallback).toContain('The settings');
        expect(found!.diagnostics).toEqual([]);
    });

    test('the last line of a reply still arriving is no image until it ends, since words may follow it', () => {
        const line = '![The settings](attachment:att_1)';
        expect(compileUi(line, { id: 'm1' })).toEqual([]);
        expect(compileUi(`${line} shows it`, { id: 'm1' })).toEqual([]);
        expect(compileUi(`${line}\n`, { id: 'm1' })).toHaveLength(1);
        expect(compileUi(line, { id: 'm1', final: true })).toHaveLength(1);
    });

    test('several in a row become one Gallery, and latest is the last generated one', () => {
        const [gallery] = compile('![One](attachment:a "Light")\n\n![Two](attachment:b)\n![](attachment:latest)');
        expect(gallery!.nodes[0]!.type).toBe('Gallery');
        expect(gallery!.nodes[0]!.children.map((image) => image.props.attachment)).toEqual(['a', 'b', 'att_9']);
        expect(gallery!.nodes[0]!.children[0]!.fallback).toContain('Light');
    });

    test('an image in a sentence, in code or from the web stays Markdown', () => {
        expect(compile('See ![it](attachment:a) here.')).toEqual([]);
        expect(compile('```md\n![it](attachment:a)\n```')).toEqual([]);
        expect(compile('![it](https://example.com/a.png)')).toEqual([]);
        expect([uiMayDraw('![it](attachment:a)'), uiMayDraw('![it](a.png)')]).toEqual([true, false]);
    });

    test('never takes the place of a card further down', () => {
        const images = Array.from({ length: 20 }, (_, i) => `![Shot](attachment:a${i})\n\nWords.\n`).join('\n');
        const blocks = compile(`${images}\n\`\`\`ui\n<Summary>Done</Summary>\n\`\`\``);
        expect(blocks).toHaveLength(UI_REPLY_LIMITS.images + 1);
        expect(blocks.at(-1)!.nodes[0]!.type).toBe('Summary');
        expect(blocks.flatMap((item) => item.diagnostics)).toEqual([]);
    });
});

test('an agent hears nothing yet of the components and props that are only drawn', () => {
    const said = [uiSessionNote(), uiSessionNote({ catalog: 'names' }), uiReferenceText()].join('\n');

    // The plain words are fine in a description; as a prop each is followed by its question mark.
    const quiet = /\b(?:Flow|Hop|Countdown|Schedule|Weather|NowPlaying|Shifts?|Findings?|Checks?|Ref|targetLabel)\b|\b(?:note|total|check|until|target)\?/;

    expect(quiet.exec(said)).toBeNull();
    expect(UI_ANNOUNCED).toContain('Table');
});
