import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';

export type WorkspaceStatusBarProps = useRender.ComponentProps<'footer'>;

/** The 32 pixel bar of a `Workspace`'s bottom rail, with what the app reports about the work: a branch, a check, a position. */
export function WorkspaceStatusBar({ className, render, ref, ...props }: WorkspaceStatusBarProps) {
    const { t } = useTranslation('ui');

    return useRender({
        render,
        ref,
        defaultTagName: 'footer',
        props: { 'aria-label': t('workspace.status'), ...props, className: clsx('ade-workspace-status-bar', className) }
    });
}
