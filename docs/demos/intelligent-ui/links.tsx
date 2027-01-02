import type { UiProject } from '@adecore/agents-react/chat/ui';
import { Icon } from '@adecore/ui';
import { CloudSun, Waves } from 'lucide-react';
import { ui } from '../shared/intelligent-ui-tree.ts';
import { DemoBlock } from '../shared/intelligent-ui.tsx';

const PROJECTS: Record<string, UiProject> = {
    weather: { name: 'Weather', color: 'var(--chart-1)', mark: <Icon icon={CloudSun} size={12} />, open: () => undefined },
    tides: { name: 'Tides', color: 'var(--chart-3)', mark: <Icon icon={Waves} size={12} />, open: () => undefined }
};

export default function LinksDemo() {
    return (
        <DemoBlock
            nodes={[
                ui('File', { path: 'src/terminal/links.ts', line: 148 }, 'Cuts a path at a space'),
                ui('Diff', { path: 'src/preload.ts' }),
                ui('Commit', { sha: 'a1b2c3d' }),
                ui('Node', { id: 'research' }),
                ui('Node', { id: 'gone' }),
                ui('Projects', {}, ui('Project', { id: 'weather' }, 'Version 2 is live'), ui('Project', { id: 'tides' }, 'Waits for a review')),
                ui('Schedule', {}, ui('Run', { at: '03:00', state: 'running', project: 'weather' }, 'Backups'))
            ]}
            context={{
                link: (target) => {
                    if (target.type !== 'Node') {
                        return { state: 'chip' };
                    }

                    return target.id === 'research'
                        ? { state: 'chip', label: 'Research', status: 'running' }
                        : { state: 'plain', reason: 'This node no longer exists.' };
                },
                openLink: () => undefined,
                project: (id) => PROJECTS[id] ?? null
            }}
        />
    );
}
