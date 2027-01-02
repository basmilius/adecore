import { useEffect, useRef, type Ref } from 'react';
import { PromptDialog } from '../PromptDialog.tsx';

export interface ConfirmDialogProps {
    open: boolean;
    onOpenChange(open: boolean): void;
    title: string;
    description: string;
    confirmLabel: string;

    /* Closes the dialog once it resolves; a rejection stays on screen as the reason. */
    onConfirm(): Promise<void>;

    className?: string;

    ref?: Ref<HTMLDivElement>;
}

/* One destructive step, asked before it happens, over whichever dialog it was opened from. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, onConfirm, className, ref }: ConfirmDialogProps) {
    // Counts the questions, so a step that outlives its own does not close the next one.
    const asked = useRef(0);

    useEffect(() => {
        if (open) {
            asked.current += 1;
        }
    }, [open]);

    return (
        <PromptDialog
            ref={ref}
            className={className}
            open={open}
            nested
            danger
            title={title}
            description={description}
            confirmLabel={confirmLabel}
            onConfirm={async () => {
                const question = asked.current;

                await onConfirm();

                if (asked.current === question) {
                    onOpenChange(false);
                }
            }}
            onOpenChange={onOpenChange}
        />
    );
}
