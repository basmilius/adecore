import type { UiComponentName, UiProps, UiViewNode } from '@adecore/intelligent-ui';
import { Icon, Spinner } from '@adecore/ui';
import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { patchCounts } from '../../logic/patch-counts';
import { LineCounts } from '../rows/ChangedFilesRow';
import { LineChevron } from '../rows/Line';
import { uiFindingStates, uiKindIcon, uiKindTitle } from './block-kind';
import { uiLinkAction } from './link-action';
import { uiChildrenOf } from './node-text';
import type { UiRenderContext } from './render-context';
import { ShiftsLegend } from './renderers/shifts';

/* What the one component of a block adds up to, at the right of the head. Nothing for a kind without a total. */
export function UiHeadTotals({ node, context }: { node: UiViewNode; context: UiRenderContext | undefined }): ReactNode {
    const { t } = useTranslation('agent-chat');

    switch (node.type) {
        case 'Changes': {
            const changes = uiChildrenOf(node, 'Change').map((change) => change.props);

            if (changes.every((change) => change.added === undefined && change.removed === undefined)) {
                return null;
            }

            return (
                <LineCounts
                    added={changes.reduce((sum, change) => sum + (change.added ?? 0), 0)}
                    removed={changes.reduce((sum, change) => sum + (change.removed ?? 0), 0)}
                />
            );
        }
        case 'Diff': {
            const diff = context?.diff?.(node.id);

            return diff?.state === 'patch' && !diff.truncated ? <LineCounts {...patchCounts(diff.patch)} /> : null;
        }
        case 'Checks': {
            const checks = uiChildrenOf(node, 'Check');
            const open = checks.filter((check) => !check.props.done).length;
            const done = checks.length - open;

            return (
                <span className="shrink-0">
                    {[done > 0 ? t('blocks.checks.done', { count: done }) : '', open > 0 ? t('blocks.checks.open', { count: open }) : '']
                        .filter((part) => part !== '')
                        .join(', ')}
                </span>
            );
        }
        case 'Findings': {
            const states = uiFindingStates(node);

            // What moved on and what still needs an answer; the others are only counted by the title.
            const said = (['fixed', 'unexplained'] as const)
                .filter((state) => states[state] > 0)
                .map((state) => t(`blocks.findings.tally.${state}`, { count: states[state] }));

            return said.length === 0 ? null : <span className="truncate">{said.join(', ')}</span>;
        }
        case 'Shifts':
            return <ShiftsLegend props={node.props as UiProps<'Shifts'>} />;
        default:
            return null;
    }
}

/* The name of a block by its one component. The name of a Diff opens the whole change, as its chip would. */
export function UiKindTitle({ node, context }: { node: UiViewNode; context: UiRenderContext | undefined }) {
    const { t } = useTranslation('agent-chat');
    const title = uiKindTitle(t, node);
    const open = node.type === 'Diff' && context !== undefined ? uiLinkAction(t, { type: 'Diff', path: String(node.props.path) }, context).open : null;

    return (
        <>
            <Icon icon={uiKindIcon(node.type as UiComponentName)} size={16} className="mt-0.5 shrink-0" />
            {open === null ? (
                <span className="min-w-0 grow basis-0 truncate font-medium text-text">{title}</span>
            ) : (
                <span className="flex min-w-0 grow basis-0">
                    <button type="button" className="min-w-0 truncate rounded-sm font-medium text-text hover:underline" onClick={open}>
                        {title}
                    </button>
                </span>
            )}
        </>
    );
}

/*
 * The first line of a card. The whole line folds the card, apart from a link or a button in it; the chevron is
 * the control a keyboard and a screen reader meet. Without anything under it the line only stands there.
 */
export function UiBlockHeadLine({
    title,
    open,
    onToggle,
    controls,
    busy,
    totals,
    children
}: {
    title: string;
    open: boolean;
    onToggle?: () => void;
    controls: string;
    busy: boolean;
    totals: ReactNode;
    children: ReactNode;
}) {
    const toggleLine = (event: MouseEvent<HTMLDivElement>): void => {
        if (onToggle !== undefined && !(event.target as Element).closest('button, a')) {
            onToggle();
        }
    };

    return (
        <div className="group/line @container px-4 py-3 text-text-muted" onClick={toggleLine}>
            <div className="flex min-w-0 items-start gap-2.5">
                {children}
                {totals !== null && <span className="flex h-5 min-w-0 items-center gap-3">{totals}</span>}
                {busy && <Spinner size={12} className="mt-1 shrink-0" />}
                {onToggle !== undefined && (
                    <button
                        type="button"
                        aria-label={title}
                        aria-expanded={open}
                        aria-controls={controls}
                        className="-mr-1 shrink-0 rounded-sm px-1"
                        onClick={onToggle}
                    >
                        <LineChevron open={open} />
                    </button>
                )}
            </div>
        </div>
    );
}
