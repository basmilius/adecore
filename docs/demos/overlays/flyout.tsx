import { EntryRow, Flyout, Icon, IconButton, PanelHeader } from '@adecore/ui';
import { GitPullRequest, Maximize2, X } from 'lucide-react';
import { useState } from 'react';

const REQUESTS = [
    { id: '41', title: 'Retry a failed upload', detail: 'Two reviews, all checks passed' },
    { id: '42', title: 'Wait longer before every try', detail: 'Waits for a review' },
    { id: '43', title: 'Say why a card was declined', detail: 'One check failed' }
];

export default function FlyoutDemo() {
    const [panel, setPanel] = useState<HTMLElement | null>(null);
    const [row, setRow] = useState<HTMLElement | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const request = REQUESTS.find((candidate) => candidate.id === open);

    const close = (): void => {
        setOpen(null);
        setExpanded(false);
    };

    return (
        <div className="flex h-96 w-full overflow-hidden rounded-lg border border-border bg-bg">
            <div className="min-w-0 grow p-4 text-sm text-text-muted">The work stays where it is.</div>
            <aside ref={setPanel} className="flex w-64 shrink-0 flex-col border-l border-border bg-surface">
                <PanelHeader title="Pull requests" />
                <div className="p-2">
                    {REQUESTS.map((entry) => (
                        <EntryRow
                            key={entry.id}
                            icon={<Icon icon={GitPullRequest} size={14} className="text-text-muted" />}
                            title={entry.title}
                            detail={entry.detail}
                            selected={entry.id === open}
                            onClick={(event) => {
                                setRow(event.currentTarget);
                                setOpen(entry.id === open ? null : entry.id);
                            }}
                        />
                    ))}
                </div>
            </aside>
            <Flyout.Root open={request !== undefined} onOpenChange={(next) => !next && close()} beside={panel} expanded={expanded}>
                <Flyout.Popup anchor={row} width={320}>
                    <PanelHeader>
                        <Flyout.Title className="min-w-0 grow truncate text-sm font-medium text-text">{request?.title}</Flyout.Title>
                        <IconButton icon={Maximize2} label="Open in a window" size="sm" active={expanded} onClick={() => setExpanded(!expanded)} />
                        <IconButton icon={X} label="Close" size="sm" render={<Flyout.Close />} />
                    </PanelHeader>
                    <p className="p-4 text-sm text-text-muted">{request?.detail}</p>
                </Flyout.Popup>
            </Flyout.Root>
        </div>
    );
}
