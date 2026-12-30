import { uiChoiceLabel, type UiProps } from '@adecore/intelligent-ui';
import { DisabledReason, formatShortcut, Icon, KEY_SHORTCUTS, Spinner, Tooltip } from '@adecore/ui';
import clsx from 'clsx';
import { ArrowUp } from 'lucide-react';
import { createContext, useContext, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../../host/host';
import { uiChildrenOf } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UiFallbackPart } from '../UiFallbackPart';
import { useLater } from '../use-later';

/* A context this long may run past its two lines, so the row offers all of it in a tooltip. */
const LONG_CONTEXT = 120;
const SPINNER_AFTER_MS = 300;

interface ChoicesPlace {
    /* The choice that stands out: the primary one, or else the first. */
    lead: string | undefined;
    tiles: boolean;
}

const ChoicesContext = createContext<ChoicesPlace>({ lead: undefined, tiles: false });

/*
 * One proposal over the others as short buttons, or tiles beside each other under what they answer. Says once,
 * politely, that the choices opened when the reply was done; never on a block that was already done.
 */
export function ChoicesRenderer({ node, children, context }: UiRendererProps<UiProps<'Choices'>>) {
    const { t } = useTranslation('agent-chat');
    const [streamed] = useState(context.phase === 'streaming');
    const choices = uiChildrenOf(node, 'Choice');
    const lead = (choices.find((choice) => choice.props.primary === true) ?? choices[0])?.id;
    const { title } = node.props;
    const tiles = node.props.layout === 'tiles';
    const titled = title !== undefined && title !== '';

    return (
        <ChoicesContext value={{ lead, tiles }}>
            <div role="group" aria-label={titled ? title : t('blocks.choices')} className="chat-ui-bleed flex flex-col gap-2 px-4 py-3">
                {titled && <div className="font-semibold wrap-break-word text-text">{title}</div>}
                <div className={clsx('chat-ui-nodes', tiles ? 'grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2' : 'flex flex-wrap gap-1.5')}>
                    {children}
                </div>
                <span className="sr-only" role="status">
                    {streamed && context.phase === 'final' ? t('blocks.choice.ready') : ''}
                </span>
            </div>
        </ChoicesContext>
    );
}

/*
 * A button that shows what it sends: the label, and the context the agent receives under it, or in the tooltip of
 * a short one. It stays closed while the reply streams, once the block is answered and without a host to send it, and
 * remains focusable then so a screen reader hears why. A finished Choice the host would refuse for
 * its label is no button at all, but its text. The primary one stands first and says the key that picks it
 * while the focus is in the block (`UiBlockFrame`).
 */
export function ChoiceRenderer({ node, children, context }: UiRendererProps<UiProps<'Choice'>>) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const descriptionId = useId();
    const { lead, tiles } = useContext(ChoicesContext);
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
            <div className="basis-full">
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
    const leads = lead === node.id;
    const wide = leads || tiles;

    const button = (
        <button
            type="button"
            aria-disabled={closed || undefined}
            aria-describedby={described ? descriptionId : undefined}
            aria-keyshortcuts={strong && !closed ? 'Meta+Enter Control+Enter' : undefined}
            data-ui-primary-choice={strong && !closed ? '' : undefined}
            className={clsx(
                'flex min-w-0 max-w-full items-center gap-2.5 border text-left text-text transition-opacity duration-150 motion-reduce:transition-none',
                wide ? 'w-full rounded-lg' : 'rounded-md px-2.5 py-0.75',
                tiles ? 'h-full px-2.5 py-2' : leads && 'px-3 py-2.5',
                tiles ? (leads ? 'border-text' : 'border-border-strong') : 'border-border-soft bg-surface-hover',
                !closed && (tiles ? 'hover:bg-surface-hover active:bg-surface-active' : 'hover:bg-surface-active'),
                closed && !chosen && 'opacity-60'
            )}
            onClick={() => {
                if (!closed) {
                    onChoose?.(node.id);
                }
            }}
        >
            <span className="flex min-w-0 grow flex-col">
                <span className={clsx('wrap-anywhere', wide && 'font-semibold')}>{children}</span>
                {described && (
                    <span id={descriptionId} className={wide ? 'line-clamp-2 wrap-anywhere text-text-muted' : 'sr-only'}>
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
                leads &&
                !tiles && (
                    <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-text text-surface">
                        <Icon icon={ArrowUp} size={16} />
                    </span>
                )
            )}
        </button>
    );

    return (
        <div className={clsx('flex max-w-full min-w-0 flex-col', leads && !tiles && 'basis-full')}>
            {reason !== null ? (
                <DisabledReason reason={reason}>{button}</DisabledReason>
            ) : described && (!wide || detail.length > LONG_CONTEXT) ? (
                <Tooltip label={detail}>{button}</Tooltip>
            ) : (
                button
            )}
            {failed && (
                <p role="alert" className="pt-1 text-status-error">
                    {t('blocks.choice.failed')}
                </p>
            )}
        </div>
    );
}
