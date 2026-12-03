import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import type { PartProps } from '../part-props.ts';
import { RailPlacementContext } from './context.ts';

export type WorkspaceRailProps = PartProps<'nav'>;

/**
 * The row of buttons along an edge of a `Workspace`, 48 pixels across: a column at the left or the right, a
 * bar at the top or the bottom. At the right, its first separator stands on the top row's bottom line when
 * one 32 pixel button comes before it. It makes no stacking context, so a hover never covers the sheet's
 * edge; a tooltip still rises above the sheet.
 */
export function WorkspaceRail({ className, render, ref, ...props }: WorkspaceRailProps) {
    const { t } = useTranslation('ui');
    const placement = useContext(RailPlacementContext);

    return useRender({
        render,
        ref,
        defaultTagName: 'nav',
        props: {
            'aria-label': t(placement === 'left' ? 'workspace.navigation' : 'workspace.tools'),
            ...props,
            className: clsx('ade-workspace-rail', className),
            'data-placement': placement
        }
    });
}

export function WorkspaceRailSeparator({ className }: { className?: string }) {
    return <span aria-hidden className={clsx('ade-workspace-rail-separator', className)} />;
}

/** Pushes what follows to the far end of the rail. */
export function WorkspaceRailSpacer() {
    return <span aria-hidden className="ade-workspace-rail-spacer" />;
}
