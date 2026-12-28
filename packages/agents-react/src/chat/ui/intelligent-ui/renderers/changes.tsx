import type { UiProps } from '@adecore/intelligent-ui';
import { MiddleTruncate, Pill, Tooltip } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { uiLinkAction } from '../link-action';
import { uiChildrenOf, uiNodeLabel } from '../node-text';
import type { UiRendererProps } from '../render-context';

export function ChangesRenderer({ node, children }: UiRendererProps<UiProps<'Changes'>>) {
    const { t } = useTranslation('agent-chat');

    return (
        <ul aria-label={t('blocks.changes.label', { count: uiChildrenOf(node, 'Change').length })} className="chat-ui-nodes chat-ui-bleed flex flex-col py-1.5">
            {children}
        </ul>
    );
}

/*
 * One changed file as a row that opens its diff the way a Diff chip does, once the host says it can. Until
 * then, and for a file it cannot open, the row is text with the reason on its path. The note stands under
 * the row, outside the button, since its prose may hold a link of its own. Only a file that is not simply
 * changed says so.
 */
export function ChangeRenderer({ node, children, context }: UiRendererProps<UiProps<'Change'>>) {
    const { t } = useTranslation('agent-chat');
    const { path, added, removed, state } = node.props;
    const { open, reason } = uiLinkAction(t, { type: 'Diff', path }, context);
    const counted = added !== undefined || removed !== undefined;

    const name: ReactNode =
        open !== null || reason === null ? (
            <MiddleTruncate text={path} className="min-w-0 grow font-mono text-code text-text" />
        ) : (
            <Tooltip label={reason}>
                <span tabIndex={0} className="min-w-0 grow truncate rounded-sm font-mono text-code text-text-muted">
                    {path}
                </span>
            </Tooltip>
        );

    const row = (
        <>
            {name}
            {state !== undefined && state !== 'modified' && (
                <Pill shape="tag" size="sm" className="shrink-0">
                    {t(`blocks.changes.state.${state}`)}
                </Pill>
            )}
            {counted && (
                <span className="flex shrink-0 gap-2 tabular-nums">
                    <span className="min-w-8 text-right text-chat-added">
                        <span aria-hidden>+{formatNumber(added ?? 0)}</span>
                        <span className="sr-only">{t('blocks.changes.added', { count: added ?? 0 })}</span>
                    </span>
                    <span className="min-w-6 text-right text-chat-removed">
                        <span aria-hidden>-{formatNumber(removed ?? 0)}</span>
                        <span className="sr-only">{t('blocks.changes.removed', { count: removed ?? 0 })}</span>
                    </span>
                </span>
            )}
        </>
    );

    const shape = 'flex min-h-8 w-full min-w-0 items-center gap-3 px-3.5 text-left';

    return (
        <li className="flex min-w-0 flex-col">
            {open === null ? (
                <div className={shape}>{row}</div>
            ) : (
                <button type="button" className={clsx(shape, 'hover:bg-surface-hover')} onClick={open}>
                    {row}
                </button>
            )}
            {uiNodeLabel(node) !== '' && <p className="px-3.5 pb-1.5 text-2xs wrap-break-word text-text-muted">{children}</p>}
        </li>
    );
}
