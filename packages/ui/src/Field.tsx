import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { useId, type ReactNode, type Ref } from 'react';
import { FieldContext } from './field-context.ts';
import { SectionLabel } from './SectionLabel.tsx';

const HINT = 'text-xs text-text-muted';
// The body turns selection off; an error is what a person pastes into a search or a report.
const ERROR = 'text-xs text-status-error select-text';

// Beside the control the label reads at the size of what is typed, on the middle of the control's first line however tall it grows.
const LABEL_BESIDE = 'flex h-8 items-center self-start text-sm text-text-muted';

function isShown(line: ReactNode): boolean {
    return line !== undefined && line !== null && line !== '' && typeof line !== 'boolean';
}

export type FieldHintProps = useRender.ComponentProps<'p'>;

export function FieldHint({ render, className, ref, ...props }: FieldHintProps) {
    return useRender({
        render,
        ref,
        defaultTagName: 'p',
        props: { ...props, className: clsx('mt-1', HINT, className) }
    });
}

export type FormErrorProps = useRender.ComponentProps<'p'>;

/* An alert, so a screen reader hears it arrive. */
export function FormError({ render, className, ref, ...props }: FormErrorProps) {
    return useRender({
        render,
        ref,
        defaultTagName: 'p',
        props: { role: 'alert', ...props, className: clsx(ERROR, className) }
    });
}

/* A group's label names it through `aria-labelledby`; a control's points at the control. */
function FieldLabel({ id, group, horizontal, children }: { id: string; group: boolean; horizontal: boolean; children: ReactNode }) {
    if (horizontal) {
        return group ? (
            <span id={`${id}-label`} className={LABEL_BESIDE}>
                {children}
            </span>
        ) : (
            <label htmlFor={`${id}-control`} className={LABEL_BESIDE}>
                {children}
            </label>
        );
    }

    return group ? (
        <SectionLabel id={`${id}-label`}>{children}</SectionLabel>
    ) : (
        <SectionLabel render={<label htmlFor={`${id}-control`} />}>{children}</SectionLabel>
    );
}

export interface FieldProps {
    label?: ReactNode;
    hint?: ReactNode;

    /* Shown under the control and marks it invalid; null or empty shows nothing. */
    error?: ReactNode;

    /* For what a `<label>` cannot point at, such as a `Segmented`: the label then names a group around it. */
    group?: boolean;

    orientation?: 'vertical' | 'horizontal';
    className?: string;
    ref?: Ref<HTMLDivElement>;

    /* An `Input` or a `TextArea` connects to the label and the lines under it by itself, unless the field is a `group`. */
    children: ReactNode;
}

/* Horizontal, the label column is 112px, so the controls of every field in a form line up. */
export function Field({ label, hint, error, group = false, orientation = 'vertical', className, ref, children }: FieldProps) {
    const horizontal = orientation === 'horizontal';
    const id = useId();
    const hasLabel = isShown(label);
    const hasHint = isShown(hint);
    const hasError = isShown(error);
    const lines = [hasHint ? `${id}-hint` : null, hasError ? `${id}-error` : null].filter((part) => part !== null);
    const describedBy = lines.length > 0 ? lines.join(' ') : undefined;
    const control = group ? null : { id: `${id}-control`, describedBy, invalid: hasError };

    return (
        <div
            ref={ref}
            role={group ? 'group' : undefined}
            aria-labelledby={group && hasLabel ? `${id}-label` : undefined}
            aria-describedby={group ? describedBy : undefined}
            className={clsx(horizontal ? 'grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5' : 'flex flex-col gap-1.5', className)}
        >
            {hasLabel && (
                <FieldLabel id={id} group={group} horizontal={horizontal}>
                    {label}
                </FieldLabel>
            )}
            {/* A group describes itself, so an input inside it stays unconnected rather than taking an id nothing points at. */}
            <FieldContext value={control}>{horizontal ? <div className="col-start-2 min-w-0">{children}</div> : children}</FieldContext>
            {/* The stack already puts 6px above each line, so neither takes the margin a standalone hint has. */}
            {hasHint && (
                <p id={`${id}-hint`} className={clsx(HINT, horizontal && 'col-start-2')}>
                    {hint}
                </p>
            )}
            {hasError && (
                <p id={`${id}-error`} role="alert" className={clsx(ERROR, 'break-words', horizontal && 'col-start-2')}>
                    {error}
                </p>
            )}
        </div>
    );
}
