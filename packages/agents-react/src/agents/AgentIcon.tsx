import type { AgentKind } from '@adecore/agent-contracts';
import { Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Bot } from 'lucide-react';
import { siClaude, siGithubcopilot, siGooglegemini } from 'simple-icons';
import { type AgentMark, useChatHost } from '../host/host';
import { PROVIDER_PATHS } from './provider-paths';

// simple-icons removed OpenAI's mark at its request, so Codex reuses the usage page's path.
const BUILT_IN_MARKS: Partial<Record<AgentKind, AgentMark>> = {
    claude: siClaude,
    'anthropic-claude-api': { title: 'Claude API', path: PROVIDER_PATHS['anthropic-claude-api'], fillRule: 'evenodd' },
    codex: { title: 'Codex', path: PROVIDER_PATHS.codex },
    grok: { title: 'Grok', path: PROVIDER_PATHS.grok },
    gemini: siGooglegemini,
    copilot: siGithubcopilot
};

interface AgentIconProps {
    kind: AgentKind;
    size?: number;
    className?: string;

    /* Hides the mark from a screen reader, for where the agent's name stands beside it. */
    decorative?: boolean;
}

export function AgentIcon({ kind, size = 14, className, decorative = false }: AgentIconProps) {
    const mark = useChatHost().agentMarks?.[kind] ?? BUILT_IN_MARKS[kind];

    if (!mark) {
        return <Icon icon={Bot} size={size} className={className} />;
    }

    return <MarkGlyph mark={mark} size={size} className={className} decorative={decorative} />;
}

/* A mark in the current text color; `decorative` hides it from a screen reader where a label beside it says the same. */
export function MarkGlyph({ mark, size = 14, className, decorative = false }: { mark: AgentMark; size?: number; className?: string; decorative?: boolean }) {
    return (
        <svg
            {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': mark.title })}
            viewBox={mark.viewBox ?? '0 0 24 24'}
            width={size}
            height={size}
            fill="currentColor"
            className={clsx('align-middle', className)}
        >
            <path d={mark.path} fillRule={mark.fillRule ?? 'nonzero'} />
        </svg>
    );
}
