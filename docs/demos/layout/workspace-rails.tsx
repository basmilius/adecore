import {
    Button,
    IconButton,
    PaneBar,
    useTopRowSlot,
    Workspace,
    WorkspaceRail,
    WorkspaceRailSeparator,
    WorkspaceRailSpacer,
    WorkspaceStatusBar,
    WorkspaceTopRow,
    type WorkspaceLayout,
    type WorkspaceRails
} from '@adecore/ui';
import { Files, GitBranch, MessageSquare, Search, Settings, Terminal } from 'lucide-react';
import { useState } from 'react';

type Edge = keyof WorkspaceRails;

const EDGES: Record<Edge, string> = { top: 'Top rail', left: 'Left rail', right: 'Right rail', bottom: 'Bottom rail' };

const GLOWS = [
    { label: 'Orange glow', color: 'var(--chart-2)' },
    { label: 'Green glow', color: 'var(--chart-3)' }
];

function ViewBar() {
    const slot = useTopRowSlot();

    return <PaneBar title="Workspace.tsx" focused container={slot} />;
}

export default function WorkspaceRailsDemo() {
    const [edges, setEdges] = useState<Record<Edge, boolean>>({ top: true, left: true, right: true, bottom: true });
    const [layout, setLayout] = useState<WorkspaceLayout>('standard');
    const [outside, setOutside] = useState(false);
    const [sidebar, setSidebar] = useState(true);
    const [panel, setPanel] = useState(true);
    const [glow, setGlow] = useState<string | null>('var(--chart-2)');
    const [subtle, setSubtle] = useState(false);
    const [grain, setGrain] = useState(false);

    const rails: WorkspaceRails = {
        top: edges.top && (
            <WorkspaceTopRow>
                <span className="truncate text-sm text-text">Project</span>
            </WorkspaceTopRow>
        ),
        left: edges.left && (
            <WorkspaceRail>
                <IconButton icon={Files} label="Files" tooltipSide="right" active={sidebar} onClick={() => setSidebar(!sidebar)} />
                <IconButton icon={MessageSquare} label="Chats" tooltipSide="right" />
                <WorkspaceRailSpacer />
                <IconButton icon={Settings} label="Settings" tooltipSide="right" />
            </WorkspaceRail>
        ),
        right: edges.right && (
            <WorkspaceRail>
                <IconButton icon={GitBranch} label="Changes" tooltipSide="left" active={panel} onClick={() => setPanel(!panel)} />
                <WorkspaceRailSeparator />
                <IconButton icon={Search} label="Search" tooltipSide="left" />
                <IconButton icon={Terminal} label="Terminal" tooltipSide="left" />
            </WorkspaceRail>
        ),
        bottom: edges.bottom && (
            <WorkspaceStatusBar>
                <span>main</span>
                <span className="grow" />
                <span>Tests passed</span>
            </WorkspaceStatusBar>
        )
    };

    return (
        <div className="flex w-full flex-col gap-3 bg-bg p-4 text-text">
            <div className="flex flex-wrap items-center gap-2">
                {(Object.keys(EDGES) as Edge[]).map((edge) => (
                    <Button key={edge} variant="secondary" aria-pressed={edges[edge]} onClick={() => setEdges({ ...edges, [edge]: !edges[edge] })}>
                        {EDGES[edge]}
                    </Button>
                ))}
                <Button variant="secondary" aria-pressed={outside} onClick={() => setOutside(!outside)}>
                    Sidebar outside
                </Button>
                <Button variant="secondary" aria-pressed={layout === 'roomy'} onClick={() => setLayout(layout === 'roomy' ? 'standard' : 'roomy')}>
                    Roomy layout
                </Button>
                {GLOWS.map(({ label, color }) => (
                    <Button key={label} variant="secondary" aria-pressed={glow === color} onClick={() => setGlow(glow === color ? null : color)}>
                        {label}
                    </Button>
                ))}
                <Button variant="secondary" aria-pressed={subtle} onClick={() => setSubtle(!subtle)}>
                    Subtle glow
                </Button>
                <Button variant="secondary" aria-pressed={grain} onClick={() => setGrain(!grain)}>
                    Grain everywhere
                </Button>
            </div>
            <div className="h-[420px] overflow-hidden rounded-lg border border-border">
                <Workspace
                    layout={layout}
                    glow={glow}
                    glowStrength={subtle ? 0.25 : 0.5}
                    glowGrain={grain ? 'workspace' : 'glow'}
                    rails={rails}
                    sidebarPlacement={outside ? 'outside' : 'inside'}
                    sidebarWidth={160}
                    sidePanelWidth={180}
                    sidebar={sidebar && <div className="p-3 text-xs text-text-muted">Files</div>}
                    sidePanel={panel && <div className="p-3 text-xs text-text-muted">Changes</div>}
                >
                    <ViewBar />
                    <p className="p-4 text-sm text-text-muted">Turn the rails on and off. The bar of this view joins the title bar while there is one.</p>
                </Workspace>
            </div>
        </div>
    );
}
