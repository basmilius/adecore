import type { AgentKind } from '@adecore/agent-contracts';
import clsx from 'clsx';
import { AgentIcon } from '../agents/AgentIcon';

// Each CLI in its color of the usage charts, so a mark here reads as the same CLI there. A CLI without
// a chart color of its own is muted.
const CLI_COLORS: Partial<Record<AgentKind, string>> = {
    claude: 'text-chart-claude',
    codex: 'text-chart-codex',
    gemini: 'text-chart-gemini',
    copilot: 'text-chart-copilot',
    nanogpt: 'text-chart-nanogpt',
    grok: 'text-chart-grok',
    antigravity: 'text-chart-antigravity',
    'anthropic-claude-api': 'text-chart-claude-api'
};

interface CliMarkProps {
    kind: AgentKind;
    size?: number;
    className?: string;

    /* Hides the mark from a screen reader, for where the CLI's name stands beside it. */
    decorative?: boolean;
}

export function CliMark({ kind, size = 14, className, decorative }: CliMarkProps) {
    return <AgentIcon kind={kind} size={size} className={clsx('shrink-0', CLI_COLORS[kind] ?? 'text-text-muted', className)} decorative={decorative} />;
}

/* As tall as the title's first line, so the mark sits beside the name rather than between the two lines. */
export function CliTile({ kind, decorative }: { kind: AgentKind; decorative?: boolean }) {
    return (
        <span className="grid h-6 shrink-0 place-items-center">
            <CliMark kind={kind} size={24} decorative={decorative} />
        </span>
    );
}
