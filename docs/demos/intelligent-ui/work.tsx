import { ui } from '../shared/intelligent-ui-tree.ts';
import { DemoBlock } from '../shared/intelligent-ui.tsx';

export default function WorkDemo() {
    return (
        <div className="flex w-full max-w-xl flex-col gap-4">
            <DemoBlock
                nodes={[
                    ui(
                        'Flow',
                        {},
                        ui('Hop', { at: '0 s', detail: 'This happens on every train ride.' }, 'The phone reports a new network'),
                        ui('Hop', { at: '+2 s', aside: 'With an answer nothing changes' }, 'The app asks whether the route still works')
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Findings',
                        {},
                        ui(
                            'Finding',
                            {
                                title: 'The picture shares a channel with the terminal',
                                state: 'confirmed',
                                fix: 'Send the picture over a channel of its own',
                                path: 'src/channel.ts',
                                line: 40,
                                size: 'M',
                                open: true
                            },
                            'A lost frame holds the terminal up.'
                        ),
                        ui('Finding', { title: 'The first reading is late', state: 'unexplained' }, 'Seen twice in ten runs.')
                    )
                ]}
                context={{ link: () => ({ state: 'chip' }), openLink: () => undefined }}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Checks',
                        {},
                        ui('Check', {}, 'Unit tests'),
                        ui('Check', {}, 'Light and dark'),
                        ui('Check', { done: false, detail: 'No machine at hand' }, 'Windows')
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Shifts',
                        { unit: 'Mbit/s' },
                        ui('Shift', { before: 6.3, after: 16.9, detail: '20 Mbit/s, 1% loss', change: '2.7x as fast', tone: 'success' }, 'Bad wifi'),
                        ui('Shift', { before: 48.2, after: 48.1 }, 'Cable')
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui('Weather', { condition: 'partly', temperature: 4, facts: ['Wind SW 4', 'Sunset 16:41'] }, 'Dry until 14:00, then rain'),
                    ui('NowPlaying', { title: 'Random Access Memories', detail: 'Daft Punk, living room', kind: 'music', position: 740, duration: 3480 })
                ]}
            />
            <DemoBlock
                nodes={[
                    ui('Countdown', { until: '2027-01-29', from: '2026-12-01' }, 'The site goes live'),
                    ui(
                        'Schedule',
                        {},
                        ui('Run', { at: '03:00', state: 'running' }, 'Backups'),
                        ui('Run', { at: 'Every Monday', state: 'planned', detail: 'read only' }, 'Dependency updates')
                    ),
                    ui('Lines', {}, ui('Line', { tone: 'success' }, 'The release is live'), ui('Line', { icon: 'merge' }, 'Six pull requests merged'))
                ]}
            />
        </div>
    );
}
