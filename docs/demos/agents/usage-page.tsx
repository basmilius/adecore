import { UsageDialog, UsageLimitsCard, UsagePage } from '@adecore/agents-react/usage';
import { Button, ErrorBoundary, Icon, Menu } from '@adecore/ui';
import { Copy, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { AgentDemo } from '../shared/agents.tsx';

export default function UsagePageDemo() {
    const [open, setOpen] = useState(false);
    const [opened, setOpened] = useState<string | null>(null);

    return (
        <AgentDemo>
            <div className="flex items-center gap-2">
                <Button variant="primary" onClick={() => setOpen(true)}>
                    Open usage
                </Button>
                <UsageLimitsCard>
                    <Button variant="secondary">Plan limits</Button>
                </UsageLimitsCard>
                {opened !== null && <span className="text-xs text-text-muted">The app opens {opened} here.</span>}
            </div>
            <UsageDialog open={open} onOpenChange={setOpen}>
                <ErrorBoundary label="Usage">
                    <UsagePage
                        projects
                        projectActions={(project) => (
                            <>
                                <Menu.Item
                                    onClick={() => {
                                        setOpened(project.name);
                                        setOpen(false);
                                    }}
                                >
                                    <Icon icon={FolderOpen} size={14} />
                                    Open project
                                </Menu.Item>
                                <Menu.Item onClick={() => void navigator.clipboard.writeText(project.folder)}>
                                    <Icon icon={Copy} size={14} />
                                    Copy path
                                </Menu.Item>
                            </>
                        )}
                    />
                </ErrorBoundary>
            </UsageDialog>
        </AgentDemo>
    );
}
