import type { UiComponentName, UiProps, UiViewNode } from '@adecore/intelligent-ui';
import type { TFunction } from 'i18next';
import { Activity, CircleCheck, FileDiff, Image, Info, ListTodo, Search, Workflow, type LucideIcon } from 'lucide-react';
import { uiBaseName } from './link-action';
import { uiChildrenOf } from './node-text';

export type UiFindingState = NonNullable<UiProps<'Finding'>['state']>;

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

export function uiFindingStates(node: UiViewNode): Record<UiFindingState, number> {
    const counts: Record<UiFindingState, number> = { confirmed: 0, unexplained: 0, accepted: 0, fixed: 0 };

    for (const finding of uiChildrenOf(node, 'Finding')) {
        if (finding.props.state !== undefined) {
            counts[finding.props.state] += 1;
        }
    }

    return counts;
}
