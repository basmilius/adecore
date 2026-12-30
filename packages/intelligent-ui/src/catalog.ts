import { z } from 'zod';
import { parseUiEventTime } from './event-time.ts';
import { UI_TONES, uiPropList } from './prop-list.ts';

export const UI_CATALOG_VERSION = 1;
export const UiToneSchema = z.enum(UI_TONES);
export type UiTone = z.infer<typeof UiToneSchema>;

const text = z.string().max(16384);
const name = z.string().min(1).max(256);
const number = z.number().finite();
const scalar = z.union([text, number, z.boolean(), z.null()]);
const rows = z.array(z.record(z.string(), z.unknown())).max(1000);
const empty = z.strictObject({});
const tone = UiToneSchema.optional();
const tones = z.record(z.string(), UiToneSchema).optional();
const moment = text.refine((value) => parseUiEventTime(value) !== null, 'Give a time as HH:MM, a date as YYYY-MM-DD, or both as YYYY-MM-DDTHH:MM.');
const cell = z.enum(['text', 'number', 'bytes', 'duration', 'date', 'file', 'tag', 'percent']);

const UI_WEATHER_CONDITIONS = ['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'thunder', 'wind'] as const;
const UI_LINE_ICONS = ['calendar', 'clock', 'commit', 'merge', 'message', 'moon', 'person', 'release', 'sun'] as const;

export const UI_GROUPS = {
    status: { description: 'Summarize a result or show progress.', rules: 'Use one leading Summary. Children are inline prose, not headings or tables.' },
    data: { description: 'Compare values and records.', rules: 'Give numbers as numbers. Tone expresses meaning, never infer it from an increase.' },
    structure: { description: 'Organize distinct topics.', rules: 'Use Tabs for alternatives and Sections for independent topics.' },
    content: {
        description: 'Include code, attachments and sources.',
        rules: 'Image accepts a chat attachment or generated="latest", never a URL or a local path. Gallery and Compare take chat attachments too. Model takes a chat attachment of a model file, and is shown only when the person asks to see a model, never on your own after writing or changing one. The host says how to attach a file of your own.'
    },
    links: { description: 'Refer to a host-owned resource.', rules: 'The host checks every target. No arbitrary navigation or file reads.' },
    inputs: {
        description: 'Change local block state.',
        rules: 'Bind value={$name}. A Button sets a literal with action={@Set($name, value)} or restores a default with {@Reset($name)} or {@Reset()}. State stays local until a Choice sends visible context.'
    },
    choices: {
        description: 'Offer shortcuts after finished work that the person may ignore.',
        rules: 'Never a question your turn waits on (a missing fact, a decision, a go-ahead for work you would otherwise do): ask that with your own question tool if you have one, otherwise in prose. Give a short label and precise visible context. A Choice sends once after streaming ends.'
    }
} as const;

export const UI_CATALOG = {
    Summary: {
        group: 'status',
        description: 'The result in one sentence.',
        schema: z.strictObject({ tone, badge: text.optional(), detail: text.optional() }),
        content: 'title',
        aliases: { status: 'tone', variant: 'tone', type: 'tone' },
        example: '<Summary tone="success" badge="v2.4.0">The release is live</Summary>'
    },
    Callout: {
        group: 'status',
        description: 'A note that needs attention.',
        schema: z.strictObject({ tone: UiToneSchema.default('info'), title: text.optional() }),
        needs: 'tone',
        content: 'text',
        aliases: { type: 'tone', variant: 'tone', kind: 'tone', label: 'title' },
        example: '<Callout tone="warning" title="Migration needed">Run the migration before you deploy.</Callout>'
    },
    Tag: {
        group: 'status',
        description: 'A short status label.',
        schema: z.strictObject({ tone }),
        content: 'label',
        aliases: { type: 'tone', variant: 'tone', color: 'tone' },
        example: '<Tag tone="success">passed</Tag>'
    },
    Progress: {
        group: 'status',
        description: 'Progress with a label; omit value for indeterminate progress.',
        schema: z.strictObject({
            value: number.nonnegative().optional(),
            max: number.positive().optional(),
            tone,
            detail: text.optional(),
            // The count over a thin bar, or segments a person can count.
            layout: z.enum(['count', 'segments']).optional()
        }),
        unannounced: ['layout'],
        text: 'label',
        quantity: { props: ['value', 'max'] },
        example: '<Progress value={7} max={12}>Files migrated</Progress>'
    },
    Steps: {
        group: 'status',
        description: 'An ordered sequence of steps.',
        schema: empty,
        children: ['Step'],
        example: '<Steps><Step state="done" detail="4 min">Unit tests</Step><Step state="running">Integration</Step><Step>Release</Step></Steps>'
    },
    Step: {
        group: 'status',
        description: 'One step in a sequence.',
        schema: z.strictObject({
            state: z.enum(['done', 'running', 'pending', 'failed', 'skipped']).default('pending'),
            detail: text.optional(),
            // What makes the step done, on a line under it.
            until: text.optional()
        }),
        unannounced: ['until'],
        parent: 'Steps',
        needs: 'state=done|running|pending|failed|skipped',
        text: 'label',
        aliases: { status: 'state', description: 'detail' }
    },
    Timeline: {
        group: 'status',
        description: 'Events in time order.',
        schema: empty,
        children: ['Event'],
        count: { min: 1 },
        example: '<Timeline><Event at="09:12">Tag pushed</Event><Event at="09:58" tone="success" detail="Latest">Release published</Event></Timeline>'
    },
    Event: {
        group: 'status',
        description:
            'One event at a time or date; children are the title. at is HH:MM[:SS], YYYY-MM-DD, or YYYY-MM-DDTHH:MM[:SS] with an optional Z or ±HH:MM.',
        schema: z.strictObject({
            at: text,
            tone,
            detail: text.optional()
        }),
        parent: 'Timeline',
        text: 'title',
        aliases: { time: 'at', date: 'at' }
    },
    Flow: {
        group: 'status',
        description: 'How something works, as numbered hops in order.',
        schema: empty,
        unannounced: true,
        children: ['Hop'],
        count: { min: 1, max: 32 },
        example:
            '<Flow><Hop at="0 s" detail="This happens often.">The phone reports a new network</Hop><Hop aside="With an answer nothing changes">The app asks whether the route still works</Hop></Flow>'
    },
    Hop: {
        group: 'status',
        description: 'One hop of a Flow; at is when it happens, detail explains it and aside is the way it goes otherwise.',
        schema: z.strictObject({ at: text.optional(), detail: text.optional(), aside: text.optional() }),
        unannounced: true,
        parent: 'Flow',
        text: 'title',
        aliases: { time: 'at', description: 'detail', branch: 'aside' }
    },
    Checks: {
        group: 'status',
        description: 'What was checked after a piece of work, and what was not.',
        schema: empty,
        unannounced: true,
        children: ['Check'],
        count: { min: 1, max: 100 },
        example: '<Checks><Check>Unit tests</Check><Check done={false} detail="No machine at hand">Windows</Check></Checks>'
    },
    Check: {
        group: 'status',
        description: 'One check, done unless done is false; children say what it covers.',
        schema: z.strictObject({ done: z.boolean().default(true), detail: text.optional() }),
        unannounced: true,
        parent: 'Checks',
        text: 'label'
    },
    Findings: {
        group: 'status',
        description: 'What a review or an investigation turned up.',
        schema: empty,
        unannounced: true,
        children: ['Finding'],
        count: { min: 1, max: 50 },
        example:
            '<Findings><Finding title="The picture shares a channel with the terminal" state="confirmed" fix="Send the picture over a channel of its own" path="src/channel.ts" line={40} size="M">A lost frame holds the terminal up.</Finding></Findings>'
    },
    Finding: {
        group: 'status',
        description: 'One finding; children describe it, fix says what solves it, path where it is and size how much work that is.',
        schema: z.strictObject({
            title: text,
            state: z.enum(['confirmed', 'unexplained', 'accepted', 'fixed']).optional(),
            fix: text.optional(),
            path: text.optional(),
            line: number.int().positive().max(10000000).optional(),
            size: text.optional(),
            open: z.boolean().optional()
        }),
        unannounced: true,
        parent: 'Findings',
        text: 'description',
        aliases: { label: 'title', name: 'title', solution: 'fix', file: 'path', effort: 'size' },
        link: { type: 'File', props: { path: 'path', line: 'line' } }
    },
    Countdown: {
        group: 'status',
        description:
            "The time left until a moment, counted by the reader's clock; children say what it leads to. until and from are HH:MM for today, YYYY-MM-DD, or YYYY-MM-DDTHH:MM with an optional Z or ±HH:MM. With from it draws how far the period is.",
        schema: z.strictObject({ until: moment, from: moment.optional() }),
        unannounced: true,
        text: 'what it leads to',
        aliases: { to: 'until', end: 'until', start: 'from', since: 'from' },
        example: '<Countdown until="2027-01-29" from="2026-12-01">The site goes live</Countdown>'
    },
    Schedule: {
        group: 'status',
        description: 'What is planned or runs by itself, a line per run.',
        schema: empty,
        unannounced: true,
        children: ['Run'],
        count: { min: 1, max: 50 },
        example: '<Schedule><Run at="03:00" state="running">Backups</Run><Run at="Every Monday" detail="read only">Dependency updates</Run></Schedule>'
    },
    Run: {
        group: 'status',
        description: 'One planned run; at is a time or date as an Event takes it, or words such as "Every Monday". project is the id of the project it is in.',
        schema: z.strictObject({
            at: text,
            state: z.enum(['planned', 'running', 'done', 'failed', 'paused']).default('planned'),
            detail: text.optional(),
            project: name.optional()
        }),
        unannounced: true,
        parent: 'Schedule',
        text: 'title',
        aliases: { time: 'at', date: 'at', status: 'state', description: 'detail' }
    },
    Lines: {
        group: 'status',
        description: 'A few short remarks, a line each behind an icon.',
        schema: empty,
        unannounced: true,
        children: ['Line'],
        count: { min: 1, max: 20 },
        example: '<Lines><Line tone="success">The release is live</Line><Line icon="merge">Six pull requests merged</Line></Lines>'
    },
    Line: {
        group: 'status',
        description: 'One remark; without an icon it wears the one of its tone.',
        schema: z.strictObject({ icon: z.enum(UI_LINE_ICONS).optional(), tone }),
        unannounced: true,
        parent: 'Lines',
        text: 'remark',
        aliases: { type: 'tone', variant: 'tone' }
    },
    Stats: {
        group: 'data',
        description: 'A small set of key numbers.',
        // The first number large with the rest beside it, or a row for each.
        schema: z.strictObject({ layout: z.enum(['lead', 'rows']).optional() }),
        unannounced: ['layout'],
        children: ['Stat'],
        example: '<Stats><Stat label="Tests" value={6777} previous={6412} tone="success"/><Stat label="CI" value={21.6} unit="min"/></Stats>'
    },
    Stat: {
        group: 'data',
        description: 'A labeled number with an optional previous number, or a value in words.',
        schema: z.strictObject({
            label: text,
            value: z.union([number, text]),
            previous: number.optional(),
            unit: text.optional(),
            tone,
            trend: z.array(number).min(2).max(64).optional()
        }),
        parent: 'Stats',
        aliases: { title: 'label', name: 'label', prev: 'previous', suffix: 'unit' },
        quantity: { props: ['value', 'previous'], unit: 'unit' },
        textProp: 'value'
    },
    Meter: {
        group: 'data',
        description: 'A value against a limit, with an optional mark for a target; children are the label.',
        schema: z.strictObject({
            value: number,
            max: number.positive().optional(),
            mark: number.optional(),
            unit: text.optional(),
            tone,
            detail: text.optional()
        }),
        text: 'label',
        quantity: { props: ['value', 'max', 'mark'], unit: 'unit' },
        example: '<Meter value={142} max={200} mark={160} unit="k" detail="Compacts at 160k">Context</Meter>'
    },
    Parts: {
        group: 'data',
        description: 'How a whole divides into up to six parts.',
        // A row for each part, or one bar divided by them.
        schema: z.strictObject({ unit: text.optional(), layout: z.enum(['rows', 'bar']).optional() }),
        unannounced: ['layout'],
        children: ['Part'],
        count: { min: 1, max: 6 },
        example: '<Parts unit="tokens"><Part value={6100000}>Large model</Part><Part value={2400000}>Small model</Part></Parts>'
    },
    Part: {
        group: 'data',
        description: 'One part of the whole; children are its label.',
        schema: z.strictObject({ value: number.nonnegative(), tone }),
        parent: 'Parts',
        text: 'label'
    },
    EntityList: {
        group: 'data',
        description: 'Labeled facts about an entity, in two columns, or as a list where a value is long, unless layout says otherwise.',
        schema: z.strictObject({ layout: z.enum(['tiles', 'list']).optional() }),
        children: ['Entry'],
        example: '<EntityList><Entry label="ci">21 min 38 sec</Entry><Entry label="far-future-clock">16 min 46 sec</Entry></EntityList>'
    },
    Entry: {
        group: 'data',
        description: 'One labeled fact.',
        schema: z.strictObject({ label: text, as: cell.optional() }),
        parent: 'EntityList',
        text: 'value',
        aliases: { title: 'label', name: 'label', key: 'label' }
    },
    Table: {
        group: 'data',
        description: 'Rows with named columns; sort is a column key, with " desc" behind it for the largest first.',
        schema: z.strictObject({
            rows,
            sort: text.max(256).optional(),
            // The key of a note on each row, under its first cell.
            note: name.optional(),
            // The last row, by column key, which a sort never moves.
            total: z.record(z.string(), z.unknown()).optional()
        }),
        unannounced: ['note', 'total'],
        children: ['Column'],
        aliases: { data: 'rows' },
        example:
            '<Table rows={[{"job": "Unit", "ms": 262000, "status": "passed"}]}><Column key="job" title="Job"/><Column key="ms" title="Duration" as="duration"/><Column key="status" as="tag"/></Table>'
    },
    Column: {
        group: 'data',
        description: 'A field of each table row.',
        schema: z.strictObject({
            key: name,
            title: text.optional(),
            unit: text.optional(),
            as: cell.optional(),
            tones,
            // Reads yes, partly and no as marks, with any words after them, such as "partly: read only".
            check: z.boolean().optional()
        }),
        unannounced: ['check'],
        parent: 'Table',
        aliases: { label: 'title', name: 'title', field: 'key', type: 'as', format: 'as' }
    },
    Chart: {
        group: 'data',
        description: 'Compare labeled numeric series. Data rows have label and up to six numeric series.',
        schema: z.strictObject({
            kind: z.enum(['bar', 'hbar', 'stacked', 'line', 'area']),
            data: z.array(z.record(z.string(), scalar)).max(1000),
            unit: text.optional(),
            title: text.optional(),
            tones,
            // A line across the plot, such as a goal or a limit, and what it is called.
            target: number.optional(),
            targetLabel: text.optional(),
            // The side of the target that is good news, whose bars wear the color of success.
            good: z.enum(['below', 'above']).optional(),
            // Marks the bar of this moment, for labels that are hours, times or dates.
            now: z.boolean().optional()
        }),
        unannounced: ['target', 'targetLabel', 'good', 'now', '$text'],
        text: 'sentence',
        aliases: { type: 'kind', rows: 'data' },
        series: { prop: 'data', label: 'label', unit: 'unit' },
        example: '<Chart kind="stacked" data={[{"label": "Core", "passed": 32, "failed": 1}, {"label": "Client", "passed": 58, "failed": 4}]}/>'
    },
    Shifts: {
        group: 'data',
        description: 'Values before and after a change, each pair as two bars.',
        schema: z.strictObject({ unit: text.optional(), beforeLabel: text.optional(), afterLabel: text.optional() }),
        unannounced: true,
        children: ['Shift'],
        count: { min: 1, max: 24 },
        example:
            '<Shifts unit="Mbit/s"><Shift before={6.3} after={16.9} detail="20 Mbit/s, 1% loss" change="2.7x as fast" tone="success">Bad wifi</Shift></Shifts>'
    },
    Shift: {
        group: 'data',
        description: 'One value before and after; detail is what it was measured under and change what the difference comes down to.',
        schema: z.strictObject({ before: number.nonnegative(), after: number.nonnegative(), detail: text.optional(), change: text.optional(), tone }),
        unannounced: true,
        parent: 'Shifts',
        text: 'label',
        aliases: { from: 'before', to: 'after', previous: 'before', value: 'after' }
    },
    Weather: {
        group: 'data',
        description: 'The weather at a place; children say it in one sentence, facts are up to four short remarks under it.',
        schema: z.strictObject({ condition: z.enum(UI_WEATHER_CONDITIONS), temperature: number, facts: z.array(text).max(4).optional() }),
        unannounced: true,
        text: 'sentence',
        aliases: { temp: 'temperature', icon: 'condition' },
        example: '<Weather condition="partly" temperature={4} facts={["Wind SW 4", "Sunset 16:41"]}>Dry until 14:00, then rain</Weather>'
    },
    NowPlaying: {
        group: 'data',
        description: 'Music, radio or video that plays; position and duration are seconds. It only shows, a person controls nothing with it.',
        schema: z.strictObject({
            title: text,
            detail: text.optional(),
            // Where it plays, such as a room or a device.
            place: text.optional(),
            kind: z.enum(['music', 'radio', 'video']).default('music'),
            paused: z.boolean().optional(),
            position: number.nonnegative().optional(),
            duration: number.positive().optional(),
            ends: text.optional()
        }),
        unannounced: true,
        aliases: { name: 'title', artist: 'detail', type: 'kind', room: 'place', device: 'place' },
        example: '<NowPlaying title="Random Access Memories" detail="Daft Punk" place="Living room" position={740} duration={3480}/>'
    },
    Tabs: {
        group: 'structure',
        description: 'Switch between alternative topics.',
        schema: empty,
        children: ['Tab'],
        example: '<Tabs><Tab title="Summary">The release is live.</Tab><Tab title="Files">Three files changed.</Tab></Tabs>'
    },
    Tab: {
        group: 'structure',
        description: 'A named tab.',
        schema: z.strictObject({ title: text, badge: text.optional() }),
        parent: 'Tabs',
        aliases: { label: 'title', name: 'title' }
    },
    Sections: {
        group: 'structure',
        description: 'Independent collapsible topics.',
        schema: empty,
        children: ['Section'],
        example:
            '<Sections><Section title="What changed">Three handlers read the revision first.</Section><Section title="Risks">None found.</Section></Sections>'
    },
    Section: {
        group: 'structure',
        description: 'A named section, open unless open is false.',
        schema: z.strictObject({ title: text, open: z.boolean().optional(), badge: text.optional(), tone }),
        parent: 'Sections',
        aliases: { label: 'title', name: 'title' }
    },
    Columns: {
        group: 'structure',
        description: 'Two or three panes side by side, stacked where the block is narrow.',
        schema: empty,
        children: ['Pane'],
        count: { min: 2, max: 3 },
        example: '<Columns><Pane title="Before"><Tag>48 ms</Tag></Pane><Pane title="After"><Tag tone="success">11 ms</Tag></Pane></Columns>'
    },
    Pane: { group: 'structure', description: 'One pane of Columns.', schema: z.strictObject({ title: text.optional() }), parent: 'Columns' },
    Alternatives: {
        group: 'structure',
        description: 'Two to four options compared side by side. It only shows them: a person chooses with a Choice or your question tool.',
        schema: empty,
        children: ['Alternative'],
        count: { min: 2, max: 4 },
        example:
            '<Alternatives><Alternative title="In the compiler" recommended>One place for every component.<Pro>No schema changes</Pro><Con>One more step</Con></Alternative><Alternative title="Per prop">As one prop does today.<Con>Easy to forget</Con></Alternative></Alternatives>'
    },
    Alternative: {
        group: 'structure',
        description: 'One option: its words describe it, Pro and Con children argue it.',
        schema: z.strictObject({ title: text, recommended: z.boolean().optional() }),
        parent: 'Alternatives',
        children: ['Pro', 'Con'],
        text: 'description',
        aliases: { label: 'title', name: 'title' }
    },
    Pro: { group: 'structure', description: 'A point for an Alternative.', schema: empty, parent: 'Alternative', text: 'point' },
    Con: { group: 'structure', description: 'A point against an Alternative.', schema: empty, parent: 'Alternative', text: 'point' },
    Tree: {
        group: 'structure',
        description: 'A hierarchy of branches and leaves, such as folders and files.',
        schema: empty,
        children: ['Branch', 'Leaf'],
        example: '<Tree><Branch label="src"><Leaf path="src/compiler.ts" detail="changed"/><Leaf detail="new">normalize.ts</Leaf></Branch></Tree>'
    },
    Branch: {
        group: 'structure',
        description: 'A node of a Tree that holds others, open unless open is false.',
        schema: z.strictObject({ label: text, open: z.boolean().optional() }),
        parent: ['Tree', 'Branch'],
        children: ['Branch', 'Leaf'],
        aliases: { title: 'label', name: 'label' }
    },
    Leaf: {
        group: 'structure',
        description: 'An end of a Tree; children are its name. With path it opens as a File, named after the file without children.',
        schema: z.strictObject({ path: text.optional(), detail: text.optional(), tone }),
        parent: ['Tree', 'Branch'],
        text: 'name',
        link: 'File'
    },
    CodeBlock: {
        group: 'content',
        description: 'Code as text, without execution. file names where it stands, start numbers its lines from there and highlight marks line numbers.',
        schema: z.strictObject({
            language: name.optional(),
            file: text.optional(),
            start: number.int().positive().max(10000000).optional(),
            highlight: z.array(number.int().positive()).max(64).optional()
        }),
        aliases: { lang: 'language', path: 'file' },
        link: { type: 'File', props: { path: 'file', line: 'start' } },
        example: '<CodeBlock language="ts" file="src/total.ts" start={12} highlight={[12]}>const total = rows.length;</CodeBlock>'
    },
    Quote: {
        group: 'content',
        description: 'Words quoted from a log, a message or a source; mono keeps them in the code font.',
        schema: z.strictObject({ tone, source: text.optional(), mono: z.boolean().optional() }),
        content: 'text',
        example: '<Quote tone="danger" source="The build log" mono>error TS2362: the left-hand side must be a number</Quote>'
    },
    Keys: {
        group: 'content',
        description: 'A keyboard shortcut in a sentence, its keys joined with +; mod is Command on a Mac and Control elsewhere.',
        schema: empty,
        content: 'keys',
        example: '<Keys>mod+K</Keys> opens the palette'
    },
    Image: {
        group: 'content',
        description: 'A chat attachment with an optional caption.',
        schema: z
            .strictObject({ attachment: name.optional(), generated: z.literal('latest').optional(), alt: text.optional() })
            .refine(
                (props) => Boolean(props.attachment) !== Boolean(props.generated),
                'Give attachment="<id>" or generated="latest", exclusively; a URL or a path is never loaded.'
            ),
        needs: 'attachment|generated',
        text: 'caption',
        example: '<Image attachment="att_1" alt="The settings screen">Settings after the change</Image>'
    },
    Gallery: {
        group: 'content',
        description: 'A grid of images with captions; at most 24.',
        schema: empty,
        children: ['Image'],
        count: { min: 1, max: 24 },
        example: '<Gallery><Image attachment="att_1">Light</Image><Image attachment="att_2">Dark</Image></Gallery>'
    },
    Compare: {
        group: 'content',
        description: 'Two chat attachments in one frame with a handle to wipe between them; children are the caption.',
        schema: z.strictObject({ before: name, after: name, beforeLabel: text.optional(), afterLabel: text.optional() }),
        text: 'caption',
        example: '<Compare before="att_1" after="att_2" beforeLabel="Before" afterLabel="After">The sidebar is narrower.</Compare>'
    },
    Model: {
        group: 'content',
        description: 'A 3D model from a chat attachment that a person can orbit and zoom; children are the caption.',
        schema: z.strictObject({ attachment: name, alt: text.optional() }),
        needs: 'attachment',
        text: 'caption',
        example: '<Model attachment="att_1" alt="The housing">The housing with the new clip</Model>'
    },
    Sources: {
        group: 'content',
        description: 'Numbered sources without preloading.',
        // The first one large over the rest, or only where they all are from.
        schema: z.strictObject({ layout: z.enum(['list', 'feature', 'hosts']).optional() }),
        unannounced: ['layout'],
        children: ['Source'],
        example: '<Sources><Source title="The API reference" url="https://example.com/api"/></Sources>'
    },
    Source: {
        group: 'content',
        description: 'An HTTP or HTTPS source by url, or a host node by its id; exactly one.',
        schema: z
            .strictObject({ title: text, url: text.regex(/^https?:\/\//i).optional(), node: name.optional(), detail: text.optional() })
            .refine((props) => (props.url === undefined) !== (props.node === undefined), 'Give url or node, exclusively.'),
        unannounced: ['detail'],
        parent: 'Sources',
        needs: 'title url|node',
        link: { type: 'Node', props: { id: 'node' } }
    },
    Ref: {
        group: 'content',
        description: 'A pull request or an issue by its address, named by what the address says; children say what it is about.',
        schema: z.strictObject({ url: text.regex(/^https:\/\//i) }),
        unannounced: true,
        text: 'note',
        aliases: { href: 'url' },
        example: '<Ref url="https://github.com/acme/weather/pull/222">The network change</Ref>'
    },
    File: {
        group: 'links',
        description: 'A file in the project or a worktree.',
        schema: z.strictObject({ path: text, line: number.int().positive().max(10000000).optional() }),
        example: '<File path="src/compiler.ts" line={335}>Where the props are checked</File>'
    },
    Diff: {
        group: 'links',
        description:
            'A changed project file. With open the host shows its change in the block, read from git: the working tree against HEAD, or between from and to.',
        schema: z.strictObject({
            path: text,
            open: z.boolean().optional(),
            from: name.optional(),
            to: name.optional(),
            whitespace: z.enum(['show', 'hide']).optional()
        }),
        example: '<Diff path="src/compiler.ts" open>Reads a number written as text</Diff>'
    },
    Changes: {
        group: 'links',
        description: 'The files a piece of work changed, each with its lines added and removed.',
        schema: empty,
        children: ['Change'],
        count: { min: 1, max: 100 },
        example: '<Changes><Change path="src/compiler.ts" added={48} removed={6}/><Change path="src/normalize.ts" added={71} state="added"/></Changes>'
    },
    Change: {
        group: 'links',
        description: 'One changed file, opened as a Diff; children say what changed.',
        schema: z.strictObject({
            path: text,
            added: number.int().nonnegative().optional(),
            removed: number.int().nonnegative().optional(),
            state: z.enum(['added', 'modified', 'deleted', 'renamed']).optional()
        }),
        parent: 'Changes',
        text: 'note',
        aliases: { file: 'path', additions: 'added', deletions: 'removed', status: 'state' },
        link: 'Diff'
    },
    Commit: {
        group: 'links',
        description: 'A repository commit.',
        schema: z.strictObject({ sha: z.string().regex(/^[a-f\d]{7,64}$/i) }),
        example: '<Commit sha="30e7316e3">The version bump</Commit>'
    },
    Node: {
        group: 'links',
        description: 'A host node.',
        schema: z.strictObject({ id: name }),
        example: '<Node id="node_1">The chat that did the research</Node>'
    },
    Projects: {
        group: 'links',
        description: 'What happens in a few projects, a Project each.',
        // A line for each behind a dot, or the name over what is said of it.
        schema: z.strictObject({ layout: z.enum(['rows', 'labels']).optional() }),
        unannounced: true,
        children: ['Project'],
        count: { min: 1, max: 50 },
        example: '<Projects><Project id="weather">Version 2 is live</Project><Project id="tides">Waits for a review</Project></Projects>'
    },
    Project: {
        group: 'links',
        description:
            'A project of the host by its id, in a sentence or in Projects; children say what happens there. name shows where the host does not know it.',
        schema: z.strictObject({ id: name, name: text.optional() }),
        unannounced: true,
        text: 'what happens there',
        aliases: { project: 'id', projectId: 'id', title: 'name', label: 'name' },
        example: '<Project id="weather"/>'
    },
    Checklist: {
        group: 'inputs',
        description: 'Select values in a local list.',
        schema: z.strictObject({ value: z.array(scalar).max(1000) }),
        children: ['Item'],
        binding: 'value',
        implicit: [],
        example: '$picked = ["types"]\n<Checklist value={$picked}><Item value="types">Types</Item><Item value="aliases">Aliases</Item></Checklist>'
    },
    Item: {
        group: 'inputs',
        description: 'One selectable value.',
        schema: z.strictObject({ value: scalar, detail: text.optional() }),
        parent: 'Checklist',
        text: 'label'
    },
    Switch: {
        group: 'inputs',
        description: 'A local boolean.',
        schema: z.strictObject({ value: z.boolean() }),
        binding: 'value',
        text: 'label',
        example: '$notify = true\n<Switch value={$notify}>Tell me when the run is done</Switch>'
    },
    Slider: {
        group: 'inputs',
        description: 'A local number in a range.',
        schema: z
            .strictObject({ value: number, min: number, max: number, step: number.positive().optional(), unit: text.optional() })
            .refine((props) => props.min < props.max && props.value >= props.min && props.value <= props.max, 'Value must lie within an increasing range.'),
        binding: 'value',
        text: 'label',
        example: '$runs = 50\n<Slider value={$runs} min={10} max={200} step={10} unit="runs">Number of runs</Slider>'
    },
    Segmented: {
        group: 'inputs',
        description: 'Choose one local value.',
        schema: z.strictObject({ value: scalar, label: text.optional() }),
        children: ['Option'],
        binding: 'value',
        example: '$env = "staging"\n<Segmented value={$env}><Option value="dev">Dev</Option><Option value="staging">Staging</Option></Segmented>'
    },
    Select: {
        group: 'inputs',
        description: 'Choose one local value from a dropdown, for more or longer options than Segmented holds; the text beside its Options is its label.',
        schema: z.strictObject({ value: scalar }),
        children: ['Option'],
        binding: 'value',
        text: 'label',
        example: '$model = "small"\n<Select value={$model}>Model<Option value="small">Small</Option><Option value="large">Large</Option></Select>'
    },
    Radio: {
        group: 'inputs',
        description: 'Choose one local value from a list, for options that each need a line of explanation.',
        schema: z.strictObject({ value: scalar, label: text.optional() }),
        children: ['Option'],
        binding: 'value',
        example:
            '$scope = "fast"\n<Radio value={$scope}><Option value="fast" detail="Only the changed files">Fast</Option><Option value="full" detail="Every suite">Full</Option></Radio>'
    },
    Option: {
        group: 'inputs',
        description: 'One local alternative; detail is a line under it where its parent has room for one.',
        schema: z.strictObject({ value: scalar, detail: text.optional() }),
        parent: ['Segmented', 'Select', 'Radio'],
        text: 'label'
    },
    TextField: {
        group: 'inputs',
        description: 'A line of local text up to maxLength characters (256 without one, at most 1024); children are the label.',
        schema: z
            .strictObject({
                value: text,
                maxLength: z.number().int().min(1).max(1024).optional(),
                placeholder: text.max(128).optional(),
                multiline: z.boolean().optional()
            })
            .refine((props) => props.value.length <= (props.maxLength ?? 256), 'Value must not be longer than maxLength.'),
        binding: 'value',
        text: 'label',
        example: '$name = ""\n<TextField value={$name} placeholder="feat/..." maxLength={64}>Branch name</TextField>'
    },
    NumberField: {
        group: 'inputs',
        description: 'A local number a person types, within min and max where given; children are the label.',
        schema: z
            .strictObject({ value: number, min: number.optional(), max: number.optional(), step: number.positive().optional(), unit: text.optional() })
            .refine(
                (props) => (props.min === undefined || props.value >= props.min) && (props.max === undefined || props.value <= props.max),
                'Value must lie within min and max.'
            ),
        binding: 'value',
        text: 'label',
        example: '$runs = 50\n<NumberField value={$runs} min={1} max={500} unit="runs">Number of runs</NumberField>'
    },
    Button: {
        group: 'inputs',
        description: 'Run one local state action when pressed; children are the label.',
        schema: z.strictObject({ disabled: z.boolean().optional() }),
        action: 'action',
        text: 'label',
        aliases: { onClick: 'action', onPress: 'action' },
        example: '$name = "main"\n<Button action={@Reset($name)}>Clear</Button>'
    },
    Show: {
        group: 'inputs',
        description: 'Show children when the condition is true.',
        schema: z.strictObject({ when: z.boolean() }),
        example: '$details = true\n<Show when={$details}><Tag>unit</Tag></Show>'
    },
    Each: {
        group: 'inputs',
        description: 'Repeat children over local data.',
        schema: z.strictObject({ items: z.array(z.unknown()).max(1000), as: name.regex(/^[A-Za-z_][A-Za-z_\d]*$/) }),
        example: '$jobs = [{"name": "unit"}, {"name": "dom"}]\n<Each items={$jobs} as="job"><Tag>{job.name}</Tag></Each>'
    },
    Choices: {
        group: 'choices',
        description: 'Shortcuts after finished work, never a question you wait on.',
        // Tiles beside each other weigh a few options, under what they answer.
        schema: z.strictObject({ layout: z.enum(['tiles']).optional(), title: text.optional() }),
        unannounced: ['layout', 'title'],
        children: ['Choice'],
        example: '<Choices><Choice primary context="Commit the three files and push">Commit and push</Choice><Choice>Not yet</Choice></Choices>'
    },
    Choice: {
        group: 'choices',
        description: 'Send its label and visible context once.',
        schema: z.strictObject({ context: text.optional(), primary: z.boolean().optional(), disabled: z.boolean().optional() }),
        parent: 'Choices',
        text: 'label'
    }
} as const;

export type UiGroupName = keyof typeof UI_GROUPS;
export type UiComponentName = keyof typeof UI_CATALOG;
export type UiProps<Name extends UiComponentName> = z.infer<(typeof UI_CATALOG)[Name]['schema']>;

export function isUiComponent(name: string): name is UiComponentName {
    return Object.hasOwn(UI_CATALOG, name);
}

/*
 * The components an agent is told about. A new one is drawn a release before that, with
 * `unannounced`, so the clients a person has open can read it by the time an agent writes it.
 * On a component that agents already know, `unannounced` lists the props they do not.
 */
export const UI_ANNOUNCED: readonly UiComponentName[] = (Object.keys(UI_CATALOG) as UiComponentName[]).filter((name) => {
    const entry = UI_CATALOG[name];

    return !('unannounced' in entry) || entry.unannounced !== true;
});

export function uiCatalogText(): string {
    return UI_ANNOUNCED.map((name) => [name, UI_CATALOG[name]] as const)
        .map(([name, entry]) => `${name}(${uiPropList(entry).join(', ')}): ${entry.description}`)
        .join('\n');
}
