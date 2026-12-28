import type { UiProps, UiViewNode } from '@adecore/intelligent-ui';
import { Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Check, CircleMinus } from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlockLocal } from '../block-local';
import { uiChildrenOf } from '../node-text';
import { UiDrawContext, type UiRendererProps } from '../render-context';
import { FoldRow } from './FoldRow';

/*
 * What was not checked stands in sight and on top, since that is what is left for the person; what was checked is a
 * count that opens. With nothing left the list itself is what there is to see.
 */
export function ChecksRenderer({ node, children, context }: UiRendererProps<UiProps<'Checks'>>) {
    const { t } = useTranslation('agent-chat');
    const draw = useContext(UiDrawContext);
    const checks = uiChildrenOf(node, 'Check');
    const done = new Set<UiViewNode>(checks.filter((check) => check.props.done));
    const [open, setOpen] = useBlockLocal(context, node.id, () => false);

    if (done.size === checks.length) {
        return (
            <div className="chat-ui-bleed px-3.5 py-3">
                <CheckList>{children}</CheckList>
            </div>
        );
    }

    return (
        <div className="chat-ui-bleed">
            <div className="flex flex-col gap-1.5 px-3.5 py-3">
                <span className="text-2xs text-text-muted">{t('blocks.checks.left')}</span>
                {/* A child that could not be drawn as a check stands here too, once and in sight. */}
                <CheckList>
                    {draw(
                        node.children.filter((child) => !done.has(child)),
                        node.type
                    )}
                </CheckList>
            </div>
            {done.size > 0 && (
                <div className="border-t border-border-soft">
                    <FoldRow title={t('blocks.checks.done', { count: done.size })} open={open} onToggle={() => setOpen(!open)}>
                        <CheckList>{draw([...done], node.type)}</CheckList>
                    </FoldRow>
                </div>
            )}
        </div>
    );
}

function CheckList({ children }: { children: ReactNode }) {
    return <ul className="chat-ui-nodes flex flex-col gap-1.5">{children}</ul>;
}

export function CheckRenderer({ node, children }: UiRendererProps<UiProps<'Check'>>) {
    const { t } = useTranslation('agent-chat');
    const { done, detail } = node.props;

    return (
        <li className="flex min-w-0 items-start gap-2.5">
            <Icon icon={done ? Check : CircleMinus} size={14} className={clsx('mt-0.75 shrink-0', done ? 'text-text-faint' : 'text-status-needs-you')} />
            <span className="sr-only">{t(done ? 'blocks.checks.yes' : 'blocks.checks.no')}</span>
            <span className="flex min-w-0 flex-col">
                <span className="wrap-break-word text-text">{children}</span>
                {detail !== undefined && detail !== '' && <span className="text-2xs wrap-break-word text-text-muted">{detail}</span>}
            </span>
        </li>
    );
}
