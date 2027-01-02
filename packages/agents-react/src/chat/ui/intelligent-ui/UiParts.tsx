import type { UiViewNode } from '@adecore/intelligent-ui';
import clsx from 'clsx';
import { useContext, type ReactNode } from 'react';
import type { UiPart } from './block-parts';
import { UiDrawContext } from './render-context';

/* The class each run of small parts lays itself out with; a component lays out its own insides. */
const RUNS: Readonly<Record<UiPart['kind'], string>> = {
    text: '',
    buttons: 'flex flex-wrap gap-2',
    controls: 'flex flex-col gap-3',
    node: ''
};

/*
 * The parts of a card or of a tab in it, a hairline between two. Each fades in as it arrives, and for a person
 * who asked for less motion only that. A flush part pads its own rows, so they reach the edges of the card.
 * With `joined` the choices follow what is over them as its last lines, without a hairline.
 */
export function UiParts({ parts, parent, joined = false }: { parts: readonly UiPart[]; parent: string; joined?: boolean }): ReactNode {
    const draw = useContext(UiDrawContext);

    return parts.map((part) => (
        <div
            key={part.id}
            className={clsx(
                'min-w-0 transition-[opacity,translate] duration-160 ease-out motion-safe:starting:translate-y-0.5 starting:opacity-0',
                joined && part.nodes[0]?.type === 'Choices' ? 'not-first:-mt-2' : 'not-first:border-t not-first:border-border-soft',
                !part.flush && 'px-4 py-3',
                RUNS[part.kind]
            )}
        >
            {draw(part.nodes, parent)}
        </div>
    ));
}

/* The same parts without a card around them: they stand in the text of the reply, and only choices get a border. */
export function UiLooseParts({ parts, parent, framed }: { parts: readonly UiPart[]; parent: string; framed: string }): ReactNode {
    const draw = useContext(UiDrawContext);
    const isChoices = (nodes: readonly UiViewNode[]): boolean => nodes[0]?.type === 'Choices';

    return parts.map((part) => (
        <div
            key={part.id}
            className={clsx(
                'min-w-0 transition-opacity duration-160 ease-out starting:opacity-0',
                RUNS[part.kind],
                isChoices(part.nodes) && clsx(framed, 'text-xs')
            )}
        >
            {draw(part.nodes, parent)}
        </div>
    ));
}
