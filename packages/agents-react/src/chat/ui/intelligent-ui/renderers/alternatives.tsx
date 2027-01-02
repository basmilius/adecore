import type { UiProps } from '@adecore/intelligent-ui';
import { Icon, Pill } from '@adecore/ui';
import clsx from 'clsx';
import { Minus, Plus, type LucideIcon } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlockLocal } from '../block-local';
import { uiChildrenOf } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { FoldRow } from './FoldRow';

/* Whether one of the alternatives is recommended; without one there is nothing to open for the person. */
const AdvisedContext = createContext(false);

/* One line per option, of which the recommended one stands open. */
export function AlternativesRenderer({ node, children }: UiRendererProps<UiProps<'Alternatives'>>) {
    const { t } = useTranslation('agent-chat');
    const alternatives = uiChildrenOf(node, 'Alternative');

    return (
        <AdvisedContext value={alternatives.some((alternative) => alternative.props.recommended === true)}>
            <div role="group" aria-label={t('blocks.alternatives.label', { count: alternatives.length })} className="chat-ui-nodes chat-ui-bleed">
                {children}
            </div>
        </AdvisedContext>
    );
}

/*
 * It only shows: a person chooses with a Choice under it. How many points speak for and against stands in its line,
 * so the options compare while they are closed. Without a recommended one they all arrive open.
 */
export function AlternativeRenderer({ node, children, context }: UiRendererProps<UiProps<'Alternative'>>) {
    const { t } = useTranslation('agent-chat');
    const { title, recommended } = node.props;
    const advised = useContext(AdvisedContext);
    const [chosen, setChosen] = useBlockLocal<boolean | null>(context, node.id, () => null);
    const open = chosen ?? (recommended === true || !advised);
    const pros = uiChildrenOf(node, 'Pro').length;
    const cons = uiChildrenOf(node, 'Con').length;

    const tally = [pros > 0 ? t('blocks.alternatives.pros', { count: pros }) : '', cons > 0 ? t('blocks.alternatives.cons', { count: cons }) : ''].filter(
        (part) => part !== ''
    );

    return (
        <FoldRow
            title={title}
            open={open}
            onToggle={() => setChosen(!open)}
            side={
                <>
                    {recommended === true && (
                        <Pill shape="tag" size="sm" tone="accent" className="shrink-0">
                            {t('blocks.alternatives.recommended')}
                        </Pill>
                    )}
                    {tally.length > 0 && <span className="shrink-0">{tally.join(', ')}</span>}
                </>
            }
        >
            <div className="wrap-break-word text-text-muted [&>div]:mt-1 [&>div:first-of-type]:mt-1.5">{children}</div>
        </FoldRow>
    );
}

function Point({ icon, tone, said, children }: { icon: LucideIcon; tone: string; said: string; children: ReactNode }) {
    return (
        <div className="flex items-start gap-2 text-text">
            <Icon icon={icon} size={12} className={clsx('mt-1 shrink-0', tone)} />
            <span className="sr-only">{said}</span>
            <span className="min-w-0">{children}</span>
        </div>
    );
}

export function ProRenderer({ children }: UiRendererProps<UiProps<'Pro'>>) {
    const { t } = useTranslation('agent-chat');

    return (
        <Point icon={Plus} tone="text-positive" said={t('blocks.alternatives.pro')}>
            {children}
        </Point>
    );
}

export function ConRenderer({ children }: UiRendererProps<UiProps<'Con'>>) {
    const { t } = useTranslation('agent-chat');

    return (
        <Point icon={Minus} tone="text-status-error" said={t('blocks.alternatives.con')}>
            {children}
        </Point>
    );
}
