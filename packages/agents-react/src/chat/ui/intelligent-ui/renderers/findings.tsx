import type { UiProps, UiViewNode } from '@adecore/intelligent-ui';
import { Pill, type PillProps } from '@adecore/ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlockLocal } from '../block-local';
import { uiChildrenOf, uiNodeLabel } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { FoldRow } from './FoldRow';
import { UiLinkChip } from './links';

type FindingState = NonNullable<UiProps<'Finding'>['state']>;

/* Yellow is what still needs an answer; a finding that is only known, or left as it is, stays gray. */
const STATE_TONES: Readonly<Record<FindingState, NonNullable<PillProps['tone']>>> = {
    confirmed: 'muted',
    unexplained: 'needsYou',
    accepted: 'muted',
    fixed: 'idle'
};

export function uiFindingStates(node: UiViewNode): Record<FindingState, number> {
    const counts: Record<FindingState, number> = { confirmed: 0, unexplained: 0, accepted: 0, fixed: 0 };

    for (const finding of uiChildrenOf(node, 'Finding')) {
        if (finding.props.state !== undefined) {
            counts[finding.props.state] += 1;
        }
    }

    return counts;
}

export function FindingsRenderer({ children }: UiRendererProps<UiProps<'Findings'>>) {
    return <div className="chat-ui-nodes chat-ui-bleed">{children}</div>;
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
    return (
        <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
            <dt className="text-text-muted">{name}</dt>
            <dd className="min-w-0 wrap-anywhere text-text">{children}</dd>
        </div>
    );
}

/* One line per finding; what it is, what solves it, where it is and how much work that takes stand inside. */
export function FindingRenderer({ node, children, context }: UiRendererProps<UiProps<'Finding'>>) {
    const { t } = useTranslation('agent-chat');
    const { title, state, fix, path, line, size } = node.props;
    const [chosen, setChosen] = useBlockLocal<boolean | null>(context, node.id, () => null);
    const open = chosen ?? node.props.open === true;
    const facts = [fix, path, size].some((fact) => fact !== undefined && fact !== '');

    return (
        <FoldRow
            title={title}
            open={open}
            onToggle={() => setChosen(!open)}
            side={
                state !== undefined && (
                    <Pill shape="tag" size="sm" tone={STATE_TONES[state]} className="shrink-0">
                        {t(`blocks.findings.state.${state}`)}
                    </Pill>
                )
            }
        >
            {uiNodeLabel(node) !== '' && <div className="wrap-break-word text-text-muted">{children}</div>}
            {facts && (
                <dl className="flex flex-col gap-1.5">
                    {fix !== undefined && fix !== '' && <Fact name={t('blocks.findings.fix')}>{fix}</Fact>}
                    {path !== undefined && path !== '' && (
                        <Fact name={t('blocks.findings.where')}>
                            <UiLinkChip target={{ type: 'File', path, line }} context={context} />
                        </Fact>
                    )}
                    {size !== undefined && size !== '' && <Fact name={t('blocks.findings.size')}>{size}</Fact>}
                </dl>
            )}
        </FoldRow>
    );
}
