import { EntryRow, Icon, NowLine } from '@adecore/ui';
import { CircleX, Rocket, SquareTerminal } from 'lucide-react';
import { useState } from 'react';

export default function EntryRowDemo() {
    const [picked, setPicked] = useState('tests');

    return (
        <div className="flex w-80 flex-col rounded-lg border border-border bg-surface p-2">
            <EntryRow
                icon={<Icon icon={CircleX} size={14} className="text-status-error" />}
                title="Nightly tests"
                detail="2 of 1,204 tests failed"
                time="03:00"
                timeAt="start"
                selected={picked === 'tests'}
                onClick={() => setPicked('tests')}
            />
            <EntryRow
                icon={<Icon icon={Rocket} size={14} className="text-text-muted" />}
                title="Preview deploy"
                detail="Ready in 2 minutes"
                time="09:12"
                timeAt="start"
                selected={picked === 'deploy'}
                onClick={() => setPicked('deploy')}
            />
            <NowLine>11:30</NowLine>
            <EntryRow
                icon={<Icon icon={SquareTerminal} size={14} className="text-text-muted" />}
                title="Database backup"
                detail="sh scripts/backup.sh"
                time="22:00"
                timeAt="start"
                muted
                selected={picked === 'backup'}
                onClick={() => setPicked('backup')}
            />
        </div>
    );
}
