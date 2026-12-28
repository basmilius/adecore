import { uiChoiceLabel, type UiProps } from '@adecore/intelligent-ui';
import { DisabledReason, formatShortcut, Icon, KEY_SHORTCUTS, Spinner, Tooltip } from '@adecore/ui';
import clsx from 'clsx';
import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../../host/host';
import type { UiRendererProps } from '../render-context';
import { UiFallbackPart } from '../UiFallbackPart';
import { useLater } from '../use-later';

/* A context this long may run past its two lines, so the row offers all of it in a tooltip. */
const LONG_CONTEXT = 120;
const SPINNER_AFTER_MS = 300;

/* The foot of a card. Says once, politely, that the choices opened when the reply was done; never on a block that was already done. */
export function ChoicesRenderer({ children, context }: UiRendererProps<UiProps<'Choices'>>) {
    const { t } = useTranslation('agent-chat');
    const [streamed] = useState(context.phase === 'streaming');

    return (
        <div role="group" aria-label={t('blocks.choices')} className="chat-ui-nodes chat-ui-bleed flex flex-col bg-ui-tile">
            {children}
            <span className="sr-only" role="status">
                {streamed && context.phase === 'final' ? t('blocks.choice.ready') : ''}
            </span>
        </div>
    );
}

/*
 * A line that shows what it sends: the label, and under it the context the agent receives. It stays
 * closed while the reply streams, once the block is answered and without a host to send it, and
 * remains focusable then so a screen reader hears why. A finished Choice the host would refuse for
 * its label is no button at all, but its text. The primary one stands first and says the key that picks it
 * while the focus is in the block (`UiBlockFrame`).
 */
export function ChoiceRenderer({ node, children, context }: UiRendererProps<UiProps<'Choice'>>) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const descriptionId = useId();
    const { context: detail, primary, disabled } = node.props;
    const { answer, onChoose } = context;
    const chosen = answer !== null && answer.choiceId === node.id;
    const waiting = context.phase === 'streaming';
    const unavailable = disabled === true || onChoose === undefined;
    const failed = answer === null && context.failedChoiceId === node.id;
    const closed = waiting || unavailable || answer !== null;
    const slow = useLater(chosen && answer.state === 'sending', SPINNER_AFTER_MS);

    if (!waiting && uiChoiceLabel(node) === null) {
        return (
            <div className="px-3.5 py-2">
                <UiFallbackPart fallback={node.fallback} problem={{ kind: 'failed' }} />
            </div>
        );
    }

    const reason = waiting
        ? t('blocks.choice.waiting')
        : answer === null && unavailable
          ? ((disabled === true ? null : context.choiceReason) ?? t('blocks.choice.unavailable'))
          : null;

    const described = detail !== undefined && detail !== '';
    const strong = primary === true;

    const button = (
        <button
            type="button"
            aria-disabled={closed || undefined}
            aria-describedby={described ? descriptionId : undefined}
            aria-keyshortcuts={strong && !closed ? 'Meta+Enter Control+Enter' : undefined}
            data-ui-primary-choice={strong && !closed ? '' : undefined}
            className={clsx(
                'group/choice flex w-full min-w-0 items-center gap-3 px-3.5 py-2.5 text-left text-text transition-opacity duration-150 motion-reduce:transition-none',
                !closed && 'hover:bg-surface-hover active:bg-surface-active',
                closed && !chosen && 'opacity-60'
            )}
            onClick={() => {
                if (!closed) {
                    onChoose?.(node.id);
                }
            }}
        >
            <span className="flex min-w-0 grow flex-col">
                <span className="font-medium wrap-anywhere">{children}</span>
                {described && (
                    <span id={descriptionId} className="line-clamp-2 text-2xs wrap-anywhere text-text-muted">
                        {detail}
                    </span>
                )}
            </span>
            {strong && !closed && (
                <kbd
                    aria-hidden
                    className="hidden shrink-0 rounded-md bg-text/8 px-1.5 font-sans text-2xs font-medium text-text-muted group-has-focus-visible/ui:inline"
                >
                    {formatShortcut(KEY_SHORTCUTS.modEnter, host.isApplePlatform())}
                </kbd>
            )}
            {chosen ? (
                <span className="flex shrink-0 items-center gap-1.5 text-2xs text-text-muted">
                    {slow && <Spinner size={12} />}
                    {answer.state === 'queued' ? t('blocks.choice.queued') : t('blocks.choice.sent')}
                </span>
            ) : (
                <Icon icon={ArrowRight} size={14} className={clsx('shrink-0 text-text-faint', !closed && 'group-hover/choice:text-text')} />
            )}
        </button>
    );

    return (
        <div className="flex min-w-0 flex-col not-first:border-t not-first:border-border-soft">
            {reason !== null ? (
                <DisabledReason reason={reason}>{button}</DisabledReason>
            ) : described && detail.length > LONG_CONTEXT ? (
                <Tooltip label={detail}>{button}</Tooltip>
            ) : (
                button
            )}
            {failed && (
                <p role="alert" className="px-3.5 pb-2 text-2xs text-status-error">
                    {t('blocks.choice.failed')}
                </p>
            )}
        </div>
    );
}
