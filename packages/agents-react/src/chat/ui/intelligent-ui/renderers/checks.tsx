import type { UiProps } from '@adecore/intelligent-ui';
import { Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Check, CircleMinus } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlockLocal } from '../block-local';
import { uiChildrenOf } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { FoldRow } from './FoldRow';

/* Which checks a list draws: the ones still open first, and the others behind a fold. */
const ShownContext = createContext<boolean | null>(null);

/*
 * What was not checked stands in sight and on top, since that is what is left for the person; what was checked is a
 * count that opens. With nothing left the list itself is what there is to see.
 */
export function ChecksRenderer({ node, children, context }: UiRendererProps<UiProps<'Checks'>>) {
    const { t } = useTranslation('agent-chat');
    const checks = uiChildrenOf(node, 'Check');
    const done = checks.filter((check) => check.props.done).length;
    const left = checks.length - done;
    const [open, setOpen] = useBlockLocal(context, node.id, () => false);

    return (
        <div className="chat-ui-bleed">
            {left > 0 && (
                <div className="flex flex-col gap-1.5 px-3.5 py-3">
                    <span className="text-2xs text-text-muted">{t('blocks.checks.left')}</span>
                    <CheckList shown={false}>{children}</CheckList>
                </div>
            )}
            {done > 0 &&
                (left === 0 ? (
                    <div className="px-3.5 py-3">
                        <CheckList shown>{children}</CheckList>
                    </div>
                ) : (
                    <div className="border-t border-border-soft">
                        <FoldRow title={t('blocks.checks.done', { count: done })} open={open} onToggle={() => setOpen(!open)}>
                            <CheckList shown>{children}</CheckList>
                        </FoldRow>
                    </div>
                ))}
        </div>
    );
}

function CheckList({ shown, children }: { shown: boolean; children: ReactNode }) {
    return (
        <ShownContext value={shown}>
            <ul className="chat-ui-nodes flex flex-col gap-1.5">{children}</ul>
        </ShownContext>
    );
}

export function CheckRenderer({ node, children }: UiRendererProps<UiProps<'Check'>>) {
    const { t } = useTranslation('agent-chat');
    const shown = useContext(ShownContext);
    const { done, detail } = node.props;

    if (shown !== null && shown !== done) {
        return null;
    }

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
