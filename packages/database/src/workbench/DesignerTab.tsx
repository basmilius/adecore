import type { DatabaseAction } from '../actions.ts';
import { useDatabaseAction } from '../client-context.ts';
import type { Connection } from '../client/types.ts';
import { DatabaseProvider } from '../DatabaseProvider.tsx';
import { TableDesigner } from '../designer/TableDesigner.tsx';
import { useStableCallback } from '../use-stable-callback.ts';
import type { WorkbenchTab } from './tabs.ts';

interface DesignerTabProps {
    connection: Connection;
    tab: Extract<WorkbenchTab, { kind: 'designer' }>;
    onTableChange(table: string): void;
    /* Told whether the design holds changes that are not applied. */
    onDirtyChange?(dirty: boolean): void;
}

/* The designer answers a save with `edit-table`; in its own tab that is the same tab, not another one. Everything else goes on to the workbench. */
export function DesignerTab({ connection, tab, onTableChange, onDirtyChange }: DesignerTabProps) {
    const outer = useDatabaseAction();

    const onAction = useStableCallback((action: DatabaseAction): void => {
        if (action.kind === 'edit-table' && action.ref.connectionId === tab.connectionId && action.ref.schema === tab.schema) {
            onTableChange(action.ref.table);
        } else {
            outer?.(action);
        }
    });

    return (
        <DatabaseProvider onAction={onAction}>
            <TableDesigner connection={connection} schema={tab.schema} table={tab.table} onDirtyChange={onDirtyChange} className="h-full" />
        </DatabaseProvider>
    );
}
