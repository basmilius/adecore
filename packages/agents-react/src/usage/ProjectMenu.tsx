import { ContextMenu, Icon, IconButton, Menu } from '@adecore/ui';
import { ChartArea, Ellipsis } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { homePath } from './format';

/* A project that can be drawn on its own in the chart, and whether it is. */
export interface ChartToggle {
    shown: boolean;
    toggle(): void;
}

interface ProjectMenuProps {
    name: string;
    folder: string;
    /* The rows of the app, or null when it has none. */
    actions: ReactNode;
    chart: ChartToggle | null;
}

function ProjectMenuRows({ folder, actions, chart }: ProjectMenuProps) {
    const { t } = useTranslation('agent-usage');

    return (
        <>
            <Menu.Label className="max-w-80 truncate">{homePath(folder)}</Menu.Label>
            {actions}
            {actions !== null && chart !== null && <Menu.Separator />}
            {chart !== null && (
                <Menu.Item onClick={chart.toggle}>
                    <Icon icon={ChartArea} size={14} />
                    {t(chart.shown ? 'rows.showAllInChart' : 'rows.showInChart')}
                </Menu.Item>
            )}
        </>
    );
}

/* The button beside the name of a project, out of sight until its row is pointed at or the keyboard gets to it. */
export function ProjectMenuButton(props: ProjectMenuProps) {
    const { t } = useTranslation('agent-usage');

    return (
        <Menu.Root>
            <IconButton
                icon={Ellipsis}
                size="xs"
                label={t('rows.actions', { name: props.name })}
                className="ml-auto shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100"
                render={<Menu.Trigger />}
            />
            <Menu.Popup className="min-w-50">
                <ProjectMenuRows {...props} />
            </Menu.Popup>
        </Menu.Root>
    );
}

/* The same menu on a right click anywhere on the row. */
export function ProjectContextMenu({ children, ...props }: ProjectMenuProps & { children: ReactNode }) {
    return (
        <ContextMenu.Root>
            <ContextMenu.Trigger render={<li />}>{children}</ContextMenu.Trigger>
            <ContextMenu.Popup className="min-w-50">
                <ProjectMenuRows {...props} />
            </ContextMenu.Popup>
        </ContextMenu.Root>
    );
}
