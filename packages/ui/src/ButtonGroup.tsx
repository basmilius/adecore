import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import type { PartProps } from './part-props.ts';

export type ButtonGroupProps = PartProps<'div'>;

/* Icon buttons that belong together sit 1px apart; groups keep the wider gap of their container. */
export function ButtonGroup({ render, className, ref, ...props }: ButtonGroupProps) {
    return useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: { ...props, className: clsx('inline-flex items-center gap-px', className) }
    });
}
