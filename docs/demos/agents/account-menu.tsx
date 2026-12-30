import { AccountDot, AgentIcon } from '@adecore/agents-react/providers';
import { AccountMenuItem } from '@adecore/agents-react/usage';
import { Button, Menu } from '@adecore/ui';
import { AgentDemo } from '../shared/agents.tsx';

export default function AccountMenuDemo() {
    return (
        <AgentDemo>
            <Menu.Root>
                <Menu.Trigger render={<Button variant="secondary" />}>New agent</Menu.Trigger>
                <Menu.Popup className="min-w-64">
                    <Menu.Group>
                        <Menu.GroupLabel>Claude Code</Menu.GroupLabel>
                        <AccountMenuItem kind="claude" mark={<AccountDot color="blue" />} name="Personal" />
                        <AccountMenuItem kind="claude" account="claude-work" mark={<AccountDot color="amber" />} name="Work" />
                    </Menu.Group>
                    <Menu.Separator />
                    <AccountMenuItem kind="codex" mark={<AgentIcon kind="codex" decorative />} name="Codex" />
                </Menu.Popup>
            </Menu.Root>
        </AgentDemo>
    );
}
