import type { UiProps } from '@adecore/intelligent-ui';
import { Pill, Tabs } from '@adecore/ui';
import clsx from 'clsx';
import { createContext, useContext, useId } from 'react';
import { useBlockLocal } from '../block-local';
import { uiParts } from '../block-parts';
import { uiChildrenOf } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_PILL } from '../tones';
import { UiParts } from '../UiParts';
import { FoldRow } from './FoldRow';

interface SectionsFold {
    /* The sections that were here when the person first opened or closed one, after which nothing opens by itself. Null until then. */
    arrived: readonly string[] | null;
    touch(): void;
}

const SectionsContext = createContext<SectionsFold>({ arrived: null, touch: () => undefined });

/* A tab that arrives while the block streams is not picked: the one that was open stays open. A badge is a small count or label beside the title. */
export function TabsRenderer({ node, children, context }: UiRendererProps<UiProps<'Tabs'>>) {
    const tabs = uiChildrenOf(node, 'Tab');
    const [picked, setPicked] = useBlockLocal<string | null>(context, node.id, () => null);
    const value = picked !== null && tabs.some((tab) => tab.id === picked) ? picked : (tabs[0]?.id ?? null);

    return (
        <Tabs.Root value={value} onValueChange={(next) => setPicked(String(next))} className="chat-ui-bleed flex flex-col">
            <Tabs.List variant="pill" overflow="scroll" className="w-full border-b border-border-soft px-2 py-1.5">
                {tabs.map((tab) => (
                    <Tabs.Tab key={tab.id} value={tab.id} data-ui-reveal={tab.id}>
                        {tab.props.title}
                        {tab.props.badge !== undefined && tab.props.badge !== '' && (
                            <span className="font-normal text-text-muted tabular-nums">{tab.props.badge}</span>
                        )}
                    </Tabs.Tab>
                ))}
            </Tabs.List>
            {children}
        </Tabs.Root>
    );
}

/* Divided as the card is, so what stands in a tab looks as it would without the strip. */
export function TabRenderer({ node, context }: UiRendererProps<UiProps<'Tab'>>) {
    return (
        <Tabs.Panel value={node.id}>
            <UiParts parts={uiParts(node.children, context)} parent="Tab" />
        </Tabs.Panel>
    );
}

export function SectionsRenderer({ node, children, context }: UiRendererProps<UiProps<'Sections'>>) {
    const [arrived, setArrived] = useBlockLocal<readonly string[] | null>(context, node.id, () => null);

    const touch = (): void => {
        if (arrived === null) {
            setArrived(uiChildrenOf(node, 'Section').map((section) => section.id));
        }
    };

    return (
        <SectionsContext value={{ arrived, touch }}>
            <div className="chat-ui-nodes chat-ui-bleed">{children}</div>
        </SectionsContext>
    );
}

/*
 * Arrives as `open` says. Without it a section arrives open until the person folds one of the set themselves.
 * The prop is read on every draw, since a section stands before its tag has streamed in whole; only what the
 * person chose is kept. The badge is a tag at the end of the header, in the section's tone.
 */
export function SectionRenderer({ node, children, context }: UiRendererProps<UiProps<'Section'>>) {
    const fold = useContext(SectionsContext);
    const { title, badge, tone } = node.props;
    const [chosen, setChosen] = useBlockLocal<boolean | null>(context, node.id, () => null);
    const open = chosen ?? node.props.open ?? (fold.arrived === null || fold.arrived.includes(node.id));

    return (
        <FoldRow
            title={title}
            revealId={node.id}
            open={open}
            onToggle={() => {
                fold.touch();
                setChosen(!open);
            }}
            side={
                badge !== undefined &&
                badge !== '' && (
                    <Pill shape="tag" size="sm" tone={tone === undefined ? 'muted' : UI_TONE_PILL[tone]} className="shrink-0">
                        {badge}
                    </Pill>
                )
            }
        >
            {children}
        </FoldRow>
    );
}

/* The one component that divides the width: its panes stand side by side and stack in a narrow block. */
export function ColumnsRenderer({ node, children }: UiRendererProps<UiProps<'Columns'>>) {
    const panes = uiChildrenOf(node, 'Pane').length;

    return (
        <div className="chat-ui-bleed @container overflow-hidden">
            <div className={clsx('chat-ui-nodes grid', panes >= 3 ? '@min-[420px]:grid-cols-3' : '@min-[420px]:grid-cols-2')}>{children}</div>
        </div>
    );
}

/* A cell of its Columns, which draws the lines to its neighbors itself; the first ones fall outside the card. */
export function PaneRenderer({ node, children }: UiRendererProps<UiProps<'Pane'>>) {
    const { title } = node.props;
    const titleId = useId();
    const named = title !== undefined && title !== '';

    return (
        <section
            aria-labelledby={named ? titleId : undefined}
            className="chat-ui-inset chat-ui-nodes -mt-px -ml-px flex min-w-0 flex-col gap-1.5 border-t border-l border-border-soft px-3.5 py-3"
        >
            {named && (
                <div id={titleId} className="text-2xs text-text-muted">
                    {title}
                </div>
            )}
            {children}
        </section>
    );
}
