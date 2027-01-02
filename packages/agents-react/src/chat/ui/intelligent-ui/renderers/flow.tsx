import type { UiProps } from '@adecore/intelligent-ui';
import { Icon } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { Split } from 'lucide-react';
import { createContext, useContext } from 'react';
import { uiChildrenOf } from '../node-text';
import type { UiRendererProps } from '../render-context';

interface FlowPlaces {
    numbers: ReadonlyMap<string, number>;
    /* Whether any hop has a time, which gives every one of them the column for it. */
    timed: boolean;
}

const FlowContext = createContext<FlowPlaces>({ numbers: new Map(), timed: false });

/* How something works, as numbered hops on one rail. */
export function FlowRenderer({ node, children }: UiRendererProps<UiProps<'Flow'>>) {
    const hops = uiChildrenOf(node, 'Hop');

    const places = {
        numbers: new Map(hops.map((hop, index) => [hop.id, index + 1])),
        timed: hops.some((hop) => hop.props.at !== undefined && hop.props.at !== '')
    };

    return (
        <FlowContext value={places}>
            <ol className="chat-ui-nodes flex flex-col">{children}</ol>
        </FlowContext>
    );
}

/* A hop beside its number: when it happens at the left, what it does, and the way it goes otherwise behind a fork. */
export function HopRenderer({ node, children }: UiRendererProps<UiProps<'Hop'>>) {
    const { numbers, timed } = useContext(FlowContext);
    const { at, detail, aside } = node.props;

    return (
        <li className="group/hop flex min-w-0 items-stretch gap-3">
            {timed && <span className="w-16 shrink-0 text-right wrap-anywhere text-text-muted tabular-nums">{at}</span>}
            <span aria-hidden className="flex shrink-0 flex-col items-center">
                <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-text/8 px-1 text-2xs font-medium text-text tabular-nums">
                    {formatNumber(numbers.get(node.id) ?? 1)}
                </span>
                <span className="my-1 w-px grow bg-border group-last/hop:hidden" />
            </span>
            <span className={clsx('flex min-w-0 grow flex-col gap-0.5 pb-3.5 group-last/hop:pb-0')}>
                <span className="font-medium wrap-break-word text-text">{children}</span>
                {detail !== undefined && detail !== '' && <span className="wrap-break-word text-text-muted">{detail}</span>}
                {aside !== undefined && aside !== '' && (
                    <span className="mt-0.5 flex min-w-0 items-start gap-2 text-text">
                        <Icon icon={Split} size={12} className="mt-1 shrink-0 rotate-90 text-text-muted" />
                        <span className="min-w-0 wrap-break-word">{aside}</span>
                    </span>
                )}
            </span>
        </li>
    );
}
