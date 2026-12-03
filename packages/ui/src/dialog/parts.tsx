import {
    Dialog as EngineDialog,
    DialogBackdrop as EngineBackdrop,
    DialogClose as EngineClose,
    DialogContent as EngineContent,
    DialogDescription as EngineDescription,
    DialogTitle as EngineTitle,
    DialogTrigger as EngineTrigger
} from '@ui-sdk/react/dialog';
import clsx from 'clsx';
import { createContext, useContext, useState } from 'react';
import { withClass } from '../class-name.ts';
import { useDialogLayer } from '../dialog-layer.ts';
import { changeDetailsOf, flag, focusTargetOf, popupContainer, useRender, renderWith, useEngineStyles } from '../engine.ts';
import { mergeRefs } from '../merge-refs.ts';
import type { FocusTarget, OpenProps, PartProps } from '../part-props.ts';

const DialogOpenContext = createContext(false);

/* Every question is as wide as the others, whatever it asks. */
const SIZE = {
    sm: 'w-[420px] p-5'
} as const;

export interface DialogRootProps extends OpenProps {
    onOpenChangeComplete?(open: boolean): void;

    /* Off for a dialog that leaves the rest of the window usable while it is up. */
    modal?: boolean;

    /* Keeps a click outside the dialog from closing it, for a dialog that holds work a stray click must not lose. */
    disablePointerDismissal?: boolean;
}

export function DialogRoot({ open, defaultOpen, onOpenChange, modal = true, disablePointerDismissal = false, ...props }: DialogRootProps) {
    // Followed rather than taken over, so a dialog that keeps its own state still does.
    const [seen, setSeen] = useState(defaultOpen ?? false);

    useEngineStyles();

    return (
        <DialogOpenContext value={open ?? seen}>
            <EngineDialog
                open={open}
                defaultOpen={defaultOpen}
                container={popupContainer()}
                modal={modal}
                closeOnOutsidePress={!disablePointerDismissal}
                onOpenChange={(next, details) => {
                    onOpenChange?.(next, changeDetailsOf(details));

                    if (!details.canceled) {
                        setSeen(next);
                    }
                }}
                {...props}
            />
        </DialogOpenContext>
    );
}

interface OpenState {
    readonly open: boolean;
}

export type DialogTriggerProps = PartProps<'button'>;

/* `data-popup-open` while its dialog is open. */
export function DialogTrigger({ render, ...props }: DialogTriggerProps) {
    return <EngineTrigger render={renderWith<OpenState>('button', render, (state) => ({ 'data-popup-open': flag(state.open) }))} {...props} />;
}

export type DialogCloseProps = PartProps<'button'>;

export function DialogClose({ value, ...props }: DialogCloseProps) {
    return <EngineClose value={value === undefined ? undefined : String(value)} {...props} />;
}

export type DialogPopupProps = PartProps<'div'> & {
    initialFocus?: FocusTarget;
    finalFocus?: FocusTarget;

    /* `sm` is the dialog of a question or a few fields. Without a size the popup is as wide as its `className` says. */
    size?: keyof typeof SIZE;

    /* Always over another dialog. A dialog that opens while another one is up stacks by itself. */
    nested?: boolean;

    backdrop?: boolean;
    backdropClassName?: string;
    keepMounted?: boolean;
};

interface ContentState {
    readonly nestedOpen: boolean;
}

/* The backdrop and the popup of a dialog in one part; `useDialogLayer` says whether it stacks. */
export function DialogPopup({
    size,
    nested = false,
    backdrop = true,
    backdropClassName,
    keepMounted,
    initialFocus,
    finalFocus,
    className,
    ref,
    render,
    ...props
}: DialogPopupProps) {
    const stacked = useDialogLayer(useContext(DialogOpenContext)) || nested;
    const [popup, setPopup] = useState<HTMLElement | null>(null);

    return (
        <>
            {backdrop && <EngineBackdrop className={clsx('dialog-backdrop', stacked && 'dialog-backdrop-nested', backdropClassName)} />}
            <EngineContent
                keepMounted={keepMounted}
                initialFocus={focusTargetOf(initialFocus, () => popup)}
                finalFocus={focusTargetOf(finalFocus, () => popup)}
                ref={mergeRefs(setPopup, ref)}
                className={withClass(clsx('dialog-popup', size !== undefined && SIZE[size], stacked && 'dialog-popup-nested'), className)}
                render={renderWith<ContentState>('div', render, (state) => ({ 'data-nested-dialog-open': flag(state.nestedOpen) }))}
                {...props}
            />
        </>
    );
}

export type DialogTitleProps = PartProps<'h2'> & {
    /* `lg` for a dialog with a header of its own rather than a question. */
    size?: 'base' | 'lg';
};

export function DialogTitle({ size = 'base', className, ...props }: DialogTitleProps) {
    return <EngineTitle className={withClass(clsx(size === 'lg' ? 'text-lg' : 'text-base', 'font-semibold text-text'), className)} {...props} />;
}

const DESCRIPTION = { sm: 'text-sm text-text-muted', xs: 'text-xs text-text-muted' } as const;

export type DialogDescriptionProps = PartProps<'p'> & {
    size?: keyof typeof DESCRIPTION;
};

/* What a screen reader reads as the dialog's description. It carries no margin. */
export function DialogDescription({ size = 'sm', className, ...props }: DialogDescriptionProps) {
    return <EngineDescription className={withClass(DESCRIPTION[size], className)} {...props} />;
}

export type DialogTextProps = PartProps<'p'> & {
    size?: keyof typeof DESCRIPTION;
};

/* Styled as the description without being the dialog's description. */
export function DialogText({ size = 'sm', render, className, ref, ...props }: DialogTextProps) {
    return useRender({ render, ref, defaultTagName: 'p', props: { ...props, className: clsx(DESCRIPTION[size], className) } });
}

export type DialogFooterProps = PartProps<'div'>;

/* The main action goes last, and so on the right. */
export function DialogFooter({ render, className, ref, ...props }: DialogFooterProps) {
    return useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: { ...props, className: clsx('mt-4 flex flex-wrap items-center justify-end gap-2', className) }
    });
}
