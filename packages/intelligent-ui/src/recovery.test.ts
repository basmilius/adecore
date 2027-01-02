import { describe, expect, test } from 'bun:test';
import { block } from './block.fixture.test.ts';
import { UI_CATALOG, type UiComponentName } from './catalog.ts';
import { type UiViewNode } from './model.ts';
import { evaluateUiBlock, resolveUiChoice, uiChoiceLabel } from './runtime.ts';

function choices(source: string): UiViewNode[] {
    return evaluateUiBlock(block(source)).nodes.find((node) => node.type === 'Choices')!.children;
}

describe('a malformed prop', () => {
    test('a bare prop name is true, as in JSX, and keeps every label', () => {
        const compiled = block('<Choices><Choice primary context="Run">Run</Choice><Choice>Keep</Choice></Choices>');
        expect(compiled.diagnostics).toEqual([]);
        const [first, second] = choices('<Choices><Choice primary context="Run">Run</Choice><Choice>Keep</Choice></Choices>');
        expect(first!.props).toEqual({ primary: true, context: 'Run' });
        expect([uiChoiceLabel(first!), uiChoiceLabel(second!)]).toEqual(['Run', 'Keep']);
        expect(block('<Choices><Choice primary>Go</Choice></Choices>').nodes[0]!.children[0]!.props).toEqual({ primary: true });
    });

    test('costs only its own token: the tag still closes, its children and neighbors stay', () => {
        const compiled = block('<Choices><Choice tone=loud context="Run">Run</Choice><Choice>Keep</Choice></Choices>');
        expect(compiled.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['invalid_prop']);
        const [first, second] = compiled.nodes[0]!.children;
        expect(first!.error).toBe('invalid_syntax');
        expect(first!.props.context).toBe('Run');
        expect(first!.children.map((child) => child.props.text)).toEqual(['Run']);
        expect(second!.error).toBeUndefined();
        expect(compiled.fallback).toContain('Run');
        expect(compiled.fallback).toContain('Keep');
        expect(compiled.fallback).not.toContain('<Choice');
    });

    test('finds its closing tag however the tag closes it, keeping its children and siblings', () => {
        for (const close of ['</Choice >', '</Choice\n>', '</Choice\t \n>']) {
            const compiled = block(`<Choices><Choice context=bad>Run${close}<Choice>Keep</Choice></Choices>`);
            expect(compiled.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['invalid_prop']);
            const [first, second] = compiled.nodes[0]!.children;
            expect(first!.error).toBe('invalid_syntax');
            expect(first!.children.map((child) => child.props.text)).toEqual(['Run']);
            expect(second!.children.map((child) => child.props.text)).toEqual(['Keep']);
            expect(compiled.fallback.trim()).toBe('Run\nKeep');
        }
    });

    test('a CodeBlock ends at its closing tag with whitespace before the bracket', () => {
        const compiled = block('<CodeBlock>x</CodeBlock >\n<Summary>Done</Summary>');
        expect(compiled.diagnostics).toEqual([]);
        expect(compiled.nodes.map((node) => node.children[0].props.text)).toEqual(['x', 'Done']);
    });

    test('a tag that lost a prop and is never closed ends at its own bracket', () => {
        const compiled = block('<Summary>One</Summary>\n<Stat value=>\n<Summary>Two</Summary>');
        expect(compiled.nodes.map((node) => node.type)).toEqual(['Summary', 'Stat', 'Summary']);
        expect(compiled.nodes[1]!.error).toBeDefined();
    });

    test('waits for more text while it streams', () => {
        for (const prefix of ['<Choices><Choice primary', '<Choices><Choice primary ', '<Choices><Choice context="Ru']) {
            expect(block(prefix, false).diagnostics).toEqual([]);
        }
    });
});

describe('a Choice that cannot send', () => {
    test('is an error in a final block when it never closed or has no label', () => {
        const unclosed = block('<Choices><Choice context="Run checks">Run checks');
        expect(unclosed.nodes[0]!.children[0]!.error).toBe('unclosed_tag');

        for (const source of ['<Choices><Choice context="Run checks"></Choice></Choices>', '<Choices><Choice>  </Choice></Choices>']) {
            const compiled = block(source);
            expect(compiled.nodes[0]!.children[0]!.error).toBe('invalid_props');
            expect(compiled.diagnostics.map((diagnostic) => diagnostic.message)).toContain('A choice needs a visible label.');
        }

        expect(block('<Choices><Choice context="Run checks">Run checks', false).nodes[0]!.children[0]!.error).toBeUndefined();
        expect(block('<Choices><Choice>{$missing}</Choice></Choices>').nodes[0]!.children[0]!.error).toBeUndefined();
    });

    test('has no label for the page and is refused by the host, for the same reasons', () => {
        const refused = [
            '<Choices><Choice context="Run checks"></Choice></Choices>',
            '<Choices><Choice context="Run checks">Run checks',
            '<Choices><Choice context="Run checks">Run {$missing}</Choice></Choices>',
            '$empty = ""\n<Choices><Choice context="Run checks">{$empty}</Choice></Choices>'
        ];

        for (const source of refused) {
            const choice = choices(source)[0]!;
            expect(uiChoiceLabel(choice)).toBeNull();
            expect(() => resolveUiChoice(block(source), choice.id)).toThrow();
        }

        const valid = choices('<Choices><Choice context="Run checks"> Run   checks </Choice></Choices>')[0]!;
        expect(uiChoiceLabel(valid)).toBe('Run checks');
        expect(resolveUiChoice(block('<Choices><Choice context="Run checks"> Run   checks </Choice></Choices>'), valid.id).label).toBe('Run checks');
    });
});

/* Props that only style a node or drive local state; every other prop is content another reader needs. */
const PRESENTATIONAL: Partial<Record<UiComponentName, readonly string[]>> = {
    Summary: ['tone'],
    Callout: ['tone'],
    Tag: ['tone'],
    Progress: ['tone'],
    Stat: ['tone', 'trend'],
    Meter: ['tone'],
    Part: ['tone'],
    EntityList: ['layout'],
    Entry: ['as'],
    Table: ['sort'],
    Chart: ['kind', 'tones'],
    Column: ['as', 'tones', 'check'],
    Shifts: ['beforeLabel', 'afterLabel'],
    Shift: ['tone'],
    Line: ['icon', 'tone'],
    NowPlaying: ['kind'],
    Finding: ['open'],
    Section: ['open', 'tone'],
    Alternative: ['recommended'],
    Branch: ['open'],
    Leaf: ['tone'],
    CodeBlock: ['language', 'start', 'highlight'],
    Quote: ['tone', 'mono'],
    Diff: ['open', 'from', 'to', 'whitespace'],
    Radio: ['value'],
    NumberField: ['value', 'min', 'max', 'step', 'unit'],
    Image: ['generated', 'attachment'],
    Model: ['attachment'],
    Choice: ['primary', 'disabled'],
    Button: ['disabled'],
    Checklist: ['value'],
    Item: ['value'],
    Switch: ['value'],
    Slider: ['value', 'min', 'max', 'step', 'unit'],
    Segmented: ['value'],
    Select: ['value'],
    TextField: ['value', 'maxLength', 'placeholder', 'multiline'],
    Option: ['value'],
    Show: ['when'],
    Each: ['items', 'as']
};

/* A source per component whose content props each carry a marker the fallback has to keep. */
const MARKED: Partial<Record<UiComponentName, string>> = {
    Summary: '<Summary tone="danger" badge="mark-badge" detail="mark-detail">mark-title</Summary>',
    Meter: '<Meter value={37} max={91} mark={64} unit="mark-unit" detail="mark-detail">mark-label</Meter>',
    Parts: '<Parts unit="mark-unit"><Part value={37}>mark-label</Part></Parts>',
    Columns: '<Columns><Pane title="mark-title">mark-body</Pane><Pane>mark-other</Pane></Columns>',
    Alternatives:
        '<Alternatives><Alternative title="mark-title">mark-body<Pro>mark-pro</Pro><Con>mark-con</Con></Alternative><Alternative title="mark-second">mark-two</Alternative></Alternatives>',
    Tree: '<Tree><Branch label="mark-branch"><Leaf path="mark/leaf.ts" detail="mark-detail">mark-name</Leaf></Branch></Tree>',
    Quote: '<Quote source="mark-source">mark-quote</Quote>',
    Changes: '<Changes><Change path="mark/path.ts" added={37} removed={91} state="renamed">mark-note</Change></Changes>',
    CodeBlock: '<CodeBlock language="ts" file="mark/file.ts">mark-code</CodeBlock>',
    Checklist: '$picked = []\n<Checklist value={$picked}><Item value="a" detail="mark-detail">mark-label</Item></Checklist>',
    Radio: '$pick = "a"\n<Radio value={$pick} label="mark-label"><Option value="a" detail="mark-detail">mark-option</Option></Radio>',
    Segmented: '$pick = "a"\n<Segmented value={$pick} label="mark-label"><Option value="a">mark-option</Option></Segmented>',
    Callout: '<Callout tone="info" title="mark-title">mark-body</Callout>',
    Progress: '<Progress value={37} max={91} detail="mark-detail">mark-label</Progress>',
    Steps: '<Steps><Step state="failed" detail="mark-detail" until="mark-until">mark-step</Step></Steps>',
    Timeline: '<Timeline><Event at="14:02" tone="warning" detail="mark-detail">mark-title</Event></Timeline>',
    Flow: '<Flow><Hop at="mark-at" detail="mark-detail" aside="mark-aside">mark-hop</Hop></Flow>',
    Shifts: '<Shifts unit="mark-unit"><Shift before={37} after={91} detail="mark-detail" change="mark-change">mark-label</Shift></Shifts>',
    Countdown: '<Countdown until="14:02" from="2026-12-01">mark-label</Countdown>',
    Schedule: '<Schedule><Run at="mark-at" state="failed" detail="mark-detail" project="mark-project">mark-run</Run></Schedule>',
    Projects: '<Projects><Project id="mark-id" name="mark-name">mark-text</Project></Projects>',
    Lines: '<Lines><Line tone="warning">mark-line</Line></Lines>',
    Weather: '<Weather condition="rain" temperature={37} facts={["mark-wind", "mark-sunset"]}>mark-sentence</Weather>',
    NowPlaying: '<NowPlaying title="mark-title" detail="mark-detail" position={37} duration={91} ends="mark-ends" paused/>',
    Checks: '<Checks><Check done={false} detail="mark-detail">mark-check</Check></Checks>',
    Findings:
        '<Findings><Finding title="mark-title" state="fixed" fix="mark-fix" path="mark/path.ts" line={37} size="mark-size">mark-body</Finding></Findings>',
    Ref: '<Ref url="https://mark.example/acme/weather/pull/91">mark-note</Ref>',
    Stats: '<Stats><Stat label="mark-label" value={37} previous={91} unit="mark-unit"/></Stats>',
    EntityList: '<EntityList><Entry label="mark-label">mark-value</Entry></EntityList>',
    Table: '<Table rows={[{mark: 37}]}><Column key="mark" title="mark-title" unit="mark-unit"/></Table>',
    Chart: '<Chart kind="bar" title="mark-title" unit="mark-unit" data={[{label: "mark-label", value: 37}]}/>',
    Tabs: '<Tabs><Tab title="mark-title" badge="mark-badge">mark-body</Tab></Tabs>',
    Sections: '<Sections><Section title="mark-title" badge="mark-badge">mark-body</Section></Sections>',
    Image: '<Image attachment="a1" alt="mark-alt"/>',
    Gallery: '<Gallery><Image attachment="a1" alt="mark-alt">mark-caption</Image></Gallery>',
    Compare: '<Compare before="mark-before" after="mark-after" beforeLabel="mark-old" afterLabel="mark-new">mark-caption</Compare>',
    Model: '<Model attachment="a1" alt="mark-alt">mark-caption</Model>',
    Sources: '<Sources><Source title="mark-title" url="https://mark.example/"/></Sources>',
    File: '<File path="mark/path.ts" line={37}>mark-body</File>',
    Diff: '<Diff path="mark/path.ts"/>',
    Commit: '<Commit sha="abcdef1"/>',
    Node: '<Node id="mark-node"/>',
    Choices: '<Choices><Choice context="mark-context">mark-label</Choice></Choices>'
};

describe('the text fallback', () => {
    test('keeps every content prop of every component', () => {
        const nodes = (source: string): string[] => {
            const compiled = block(source);
            const types: string[] = [];

            const visit = (list: typeof compiled.nodes) => {
                for (const node of list) {
                    types.push(node.type);
                    visit(node.children);
                }
            };

            visit(compiled.nodes);

            return types;
        };

        const covered = new Set(Object.values(MARKED).flatMap((source) => nodes(source!)));

        for (const [name, entry] of Object.entries(UI_CATALOG)) {
            const content = Object.keys(entry.schema.shape).filter((prop) => !PRESENTATIONAL[name as UiComponentName]?.includes(prop));

            if (content.length > 0) {
                expect(covered.has(name)).toBe(true);
            }
        }

        for (const source of Object.values(MARKED)) {
            const compiled = block(source!);
            expect(compiled.diagnostics).toEqual([]);

            for (const marker of source!.match(/mark[\w./-]*|\b(?:37|91|abcdef1|failed|14:02|warning)\b/g) ?? []) {
                expect(compiled.fallback).toContain(marker);
            }
        }
    });

    test('says a step and its state and detail, and never the source of a tag', () => {
        expect(block('<Steps><Step state="pending" detail="Make a backup first.">Migration</Step></Steps>').fallback).toBe(
            'Migration (pending): Make a backup first.'
        );
        expect(block('<Choices><Choice tone=loud>Run</Choice></Choices>').fallback).not.toContain('<');
    });
});
