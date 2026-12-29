import { createContext, useContext } from 'react';

interface FieldControl {
    id: string;
    describedBy: string | undefined;
    invalid: boolean;
}

export const FieldContext = createContext<FieldControl | null>(null);

/* What an `Input` or a `TextArea` inside a `Field` takes over: the id its label points at, the hint and the error it is described by. */
export function useFieldControl(): FieldControl | null {
    return useContext(FieldContext);
}

const TOOLTIP_TRIGGER = 'tooltip-trigger-';

/* The id a tooltip gives a trigger without one, told apart from an id the caller sets. */
export function tooltipTriggerId(id: string): string {
    return `${TOOLTIP_TRIGGER}${id}`;
}

/* The attributes that connect a control to its field; an `id` the caller sets wins over the field's, one from a tooltip around it does not. */
export function fieldControlProps(field: FieldControl | null, id: string | undefined) {
    const own = field !== null && id?.startsWith(TOOLTIP_TRIGGER) ? undefined : id;

    return {
        id: own ?? field?.id,
        'aria-describedby': field?.describedBy,
        'aria-invalid': field?.invalid || undefined
    };
}
