import type { UiComponentName, UiProps, UiViewNode } from '@adecore/intelligent-ui';
import { Icon, Spinner } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { Activity, CircleCheck, FileDiff, Image, Info, ListTodo, Search, Workflow, type LucideIcon } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LineCounts } from '../rows/ChangedFilesRow';
import { LineChevron } from '../rows/Line';
import { uiBaseName, uiLinkAction } from './link-action';
import { uiChildrenOf } from './node-text';
import { uiPatchCounts } from './patch-clip';
import type { UiRenderContext } from './render-context';
import { uiFindingStates } from './renderers/findings';
import { ShiftsLegend } from './renderers/shifts';

/* What the block is about, as the icon of its head while its Summary has no tone. */
const KIND_ICONS: Partial<Record<UiComponentName, LucideIcon>> = {
    Stats: Activity,
    Meter: Activity,
    Parts: Activity,
    Chart: Activity,
    Shifts: Activity,
    Progress: Activity,
    Steps: ListTodo,
    Alternatives: ListTodo,
    Checklist: ListTodo,
    Gallery: Image,
    Compare: Image,
    Image,
    Flow: Workflow,
    Changes: FileDiff,
    Diff: FileDiff,
    Checks: CircleCheck,
    Findings: Search
};

export function uiKindIcon(kind: UiComponentName | null): LucideIcon {
    return (kind === null ? undefined : KIND_ICONS[kind]) ?? Info;
}

/* The name a block without a Summary takes from the one component in it. */
export function uiKindTitle(t: TFunction<'agent-chat'>, node: UiViewNode): string {
    const count = node.children.filter((child) => child.type !== '$text').length;

    switch (node.type) {
        case 'Alternatives':
            return t('blocks.head.alternatives', { count });
        case 'Steps':
            return t('blocks.progress.label');
        case 'Gallery':
            return t('blocks.gallery.label', { count });
        case 'Compare':
            return t('blocks.head.compare');
        case 'Changes':
            return t('blocks.head.changes', { count });
        case 'Checks':
            return t('blocks.head.checks');
        case 'Findings':
            return t('blocks.head.findings', { count });
        case 'Diff':
            return uiBaseName(String(node.props.path));
        default:
            return t('blocks.label');
    }
}

/* A done step is gray, since good news needs no color; the accent is where the work is. */
const SEGMENTS: Readonly<Record<UiProps<'Step'>['state'], string>> = {
    done: 'bg-text-faint',
    running: 'bg-accent',
    failed: 'bg-status-error',
    pending: 'bg-track',
    skipped: 'bg-track'
};

/* How many steps are done, and with `bar` a segment for each beside it. */
function StepsTotal({ node, bar }: { node: UiViewNode; bar: boolean }) {
    const { t } = useTranslation('agent-chat');
    const steps = uiChildrenOf(node, 'Step');
    const done = steps.filter((step) => step.props.state === 'done').length;

    return (
        <>
            {bar && (
                <span aria-hidden className="hidden h-0.75 min-w-24 grow gap-0.5 @min-[360px]:flex">
                    {steps.map((step) => (
                        <span key={step.id} className={clsx('grow rounded-full', SEGMENTS[step.props.state])} />
                    ))}
                </span>
            )}
            <span className="ml-auto shrink-0 tabular-nums">{t('blocks.progress.of', { value: formatNumber(done), max: formatNumber(steps.length) })}</span>
        </>
    );
}

/* What the one component of a block adds up to, at the right of the head. Nothing for a kind without a total. */
export function UiHeadTotals({ node, context, bar }: { node: UiViewNode; context: UiRenderContext | undefined; bar: boolean }): ReactNode {
    const { t } = useTranslation('agent-chat');

    switch (node.type) {
        case 'Steps':
            return <StepsTotal node={node} bar={bar} />;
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

            return diff?.state === 'patch' && !diff.truncated ? <LineCounts {...uiPatchCounts(diff.patch)} /> : null;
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
            <Icon icon={uiKindIcon(node.type as UiComponentName)} size={14} className="mt-0.75 shrink-0" />
            {open === null ? (
                <span className={clsx('min-w-0 truncate font-medium text-text', node.type === 'Steps' ? 'shrink-0' : 'grow basis-0')}>{title}</span>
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
    stretched,
    totals,
    children
}: {
    title: string;
    open: boolean;
    onToggle?: () => void;
    controls: string;
    busy: boolean;
    /* The totals take what the title leaves of the line, such as a bar. */
    stretched: boolean;
    totals: ReactNode;
    children: ReactNode;
}) {
    const toggleLine = (event: MouseEvent<HTMLDivElement>): void => {
        if (onToggle !== undefined && !(event.target as Element).closest('button, a')) {
            onToggle();
        }
    };

    return (
        <div className="group/line @container px-3.5 py-2.5 text-text-muted" onClick={toggleLine}>
            <div className="flex min-w-0 items-start gap-2.5">
                {children}
                {totals !== null && <span className={clsx('flex min-w-0 items-center gap-3 self-center', stretched && 'grow')}>{totals}</span>}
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
