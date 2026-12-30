interface PackageArea {
    readonly title: string;
    readonly summary: string;
    readonly packages: readonly { readonly label: string; readonly folder: string; readonly blurb: string }[];
}

/* The packages by area, in the order the nav, the reference and the home page list them. */
export const PACKAGE_AREAS: readonly PackageArea[] = [
    {
        title: 'Interface',
        summary: 'One theme for every window, with the components, charts and terminal drawn in it.',
        packages: [
            { label: 'UI', folder: 'ui', blurb: 'Menus, dialogs, fields, toasts and settings on Base UI' },
            { label: 'Charts', folder: 'charts', blurb: 'Series, heatmaps, timelines and sparklines' },
            { label: 'Terminal', folder: 'terminal', blurb: 'A terminal pane on xterm.js' }
        ]
    },
    {
        title: 'Agents',
        summary: 'Chats with coding agents, from the CLI process in the backend to the thread on screen.',
        packages: [
            { label: 'Agent contracts', folder: 'agent-contracts', blurb: 'The schemas hosts and views share' },
            { label: 'Agents', folder: 'agents', blurb: 'Chat hosts over provider CLIs' },
            { label: 'Agent views', folder: 'agents-react', blurb: 'The thread, the composer, usage and limits' },
            { label: 'Intelligent UI', folder: 'intelligent-ui', blurb: 'Components an agent answers with' }
        ]
    },
    {
        title: 'Editor',
        summary: "A code editor with its own engine, language features over LSP and review of an agent's changes.",
        packages: [
            { label: 'Editor core', folder: 'editor-core', blurb: 'Documents, history and commands' },
            { label: 'Editor', folder: 'editor', blurb: 'The DOM view of a document' },
            { label: 'Editor views', folder: 'editor-react', blurb: 'React editors with language features' },
            { label: 'LSP', folder: 'lsp', blurb: 'A Language Server Protocol client' },
            { label: 'Merge', folder: 'merge', blurb: 'Line diffs and three-way merges' }
        ]
    },
    {
        title: 'Platform',
        summary: 'The Electron main process, a background service, a database client and the helpers they share.',
        packages: [
            { label: 'Shell', folder: 'shell', blurb: 'Menus, updates and windows' },
            { label: 'Service', folder: 'service', blurb: 'A launchd job or systemd service' },
            { label: 'Database', folder: 'database', blurb: 'Browse and query SQLite and MySQL' },
            { label: 'Utils', folder: 'utils', blurb: 'Deadlines, atomic writes and path checks' },
            { label: 'Development scripts', folder: 'dev', blurb: 'Linking a checkout, starting Electron and checks' }
        ]
    },
    {
        title: 'Canvas',
        summary: 'Documents a person and an agent draw and plan in together.',
        packages: [
            { label: 'Drawing', folder: 'drawing', blurb: 'Shapes, geometry and SVG export' },
            { label: 'Diagram', folder: 'diagram', blurb: 'Directed graphs with layered layout' },
            { label: 'Plan', folder: 'plan', blurb: 'Plan trees with operations and permissions' }
        ]
    }
];
