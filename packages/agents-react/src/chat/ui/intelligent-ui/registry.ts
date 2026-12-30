import type { UiRenderers } from './render-context';
import { AlternativeRenderer, AlternativesRenderer, ConRenderer, ProRenderer } from './renderers/alternatives';
import { ChangeRenderer, ChangesRenderer } from './renderers/changes';
import { ChartRenderer } from './renderers/chart';
import { CheckRenderer, ChecksRenderer } from './renderers/checks';
import { ChoiceRenderer, ChoicesRenderer } from './renderers/choices';
import { CodeBlockRenderer, CompareRenderer, GalleryRenderer, ImageRenderer, ModelRenderer, SourceRenderer, SourcesRenderer } from './renderers/content';
import { CountdownRenderer, LineRenderer, LinesRenderer, NowPlayingRenderer, RunRenderer, ScheduleRenderer, WeatherRenderer } from './renderers/daily';
import { EntityListRenderer, EntryRenderer, StatRenderer, StatsRenderer, TableRenderer } from './renderers/data';
import { DiffRenderer } from './renderers/diff';
import { FindingRenderer, FindingsRenderer } from './renderers/findings';
import { FlowRenderer, HopRenderer } from './renderers/flow';
import {
    ButtonRenderer,
    ChecklistRenderer,
    ItemRenderer,
    NumberFieldRenderer,
    SegmentedRenderer,
    SelectRenderer,
    SliderRenderer,
    SwitchRenderer,
    TextFieldRenderer
} from './renderers/inputs';
import { KeysRenderer } from './renderers/keys';
import { CommitRenderer, FileRenderer, NodeRenderer, RefRenderer } from './renderers/links';
import { MeterRenderer, PartsRenderer } from './renderers/meter';
import { ProjectRenderer, ProjectsRenderer } from './renderers/projects';
import { QuoteRenderer } from './renderers/quote';
import { RadioRenderer } from './renderers/radio';
import { ShiftRenderer, ShiftsRenderer } from './renderers/shifts';
import { ColumnsRenderer, PaneRenderer, SectionRenderer, SectionsRenderer, TabRenderer, TabsRenderer } from './renderers/structure';
import { CalloutRenderer, ProgressRenderer, StepRenderer, StepsRenderer, SummaryRenderer, TagRenderer } from './renderers/text';
import { EventRenderer, TimelineRenderer } from './renderers/timeline';
import { BranchRenderer, LeafRenderer, TreeRenderer } from './renderers/tree';

/*
 * A renderer for every component of the catalog; a name missing here fails the typecheck. Null draws
 * nothing for the node itself: the runtime resolves Show and Each before rendering, and Column,
 * Option and Part are metadata their parent reads from its node (a table its columns, Segmented,
 * Select and Radio their options, a bar its parts).
 */
export const UI_RENDERERS: UiRenderers = {
    Summary: SummaryRenderer,
    Callout: CalloutRenderer,
    Tag: TagRenderer,
    Progress: ProgressRenderer,
    Steps: StepsRenderer,
    Step: StepRenderer,
    Timeline: TimelineRenderer,
    Event: EventRenderer,
    Flow: FlowRenderer,
    Hop: HopRenderer,
    Checks: ChecksRenderer,
    Check: CheckRenderer,
    Findings: FindingsRenderer,
    Finding: FindingRenderer,
    Countdown: CountdownRenderer,
    Schedule: ScheduleRenderer,
    Run: RunRenderer,
    Lines: LinesRenderer,
    Line: LineRenderer,
    Stats: StatsRenderer,
    Stat: StatRenderer,
    Meter: MeterRenderer,
    Parts: PartsRenderer,
    Part: null,
    EntityList: EntityListRenderer,
    Entry: EntryRenderer,
    Table: TableRenderer,
    Column: null,
    Chart: ChartRenderer,
    Shifts: ShiftsRenderer,
    Shift: ShiftRenderer,
    Weather: WeatherRenderer,
    NowPlaying: NowPlayingRenderer,
    Tabs: TabsRenderer,
    Tab: TabRenderer,
    Sections: SectionsRenderer,
    Section: SectionRenderer,
    Columns: ColumnsRenderer,
    Pane: PaneRenderer,
    Alternatives: AlternativesRenderer,
    Alternative: AlternativeRenderer,
    Pro: ProRenderer,
    Con: ConRenderer,
    Tree: TreeRenderer,
    Branch: BranchRenderer,
    Leaf: LeafRenderer,
    CodeBlock: CodeBlockRenderer,
    Quote: QuoteRenderer,
    Keys: KeysRenderer,
    Image: ImageRenderer,
    Gallery: GalleryRenderer,
    Compare: CompareRenderer,
    Model: ModelRenderer,
    Sources: SourcesRenderer,
    Source: SourceRenderer,
    Ref: RefRenderer,
    File: FileRenderer,
    Diff: DiffRenderer,
    Changes: ChangesRenderer,
    Change: ChangeRenderer,
    Commit: CommitRenderer,
    Node: NodeRenderer,
    Projects: ProjectsRenderer,
    Project: ProjectRenderer,
    Checklist: ChecklistRenderer,
    Item: ItemRenderer,
    Switch: SwitchRenderer,
    Slider: SliderRenderer,
    Segmented: SegmentedRenderer,
    Select: SelectRenderer,
    Radio: RadioRenderer,
    Option: null,
    TextField: TextFieldRenderer,
    NumberField: NumberFieldRenderer,
    Button: ButtonRenderer,
    Show: null,
    Each: null,
    Choices: ChoicesRenderer,
    Choice: ChoiceRenderer
};
