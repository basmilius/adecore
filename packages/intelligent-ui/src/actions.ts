import { UiFailure } from './budget.ts';
import { isUiComponent, UI_CATALOG } from './catalog.ts';
import type { UiExpression, UiValue } from './expression.ts';

/* The prop of a component that holds a state action, kept unevaluated, instead of a value. */
export function uiActionProp(type: string): string | undefined {
    if (!isUiComponent(type)) {
        return undefined;
    }

    const entry = UI_CATALOG[type];

    return 'action' in entry ? entry.action : undefined;
}

/*
 * The variable an action writes, or null for `@Reset()`, which restores them all. Throws for anything
 * but `@Set($name, value)`, `@Reset($name)` and `@Reset()` on a variable that `local` accepts.
 */
export function uiActionTarget(action: UiExpression, local: (name: string) => boolean): string | null {
    if (action.kind !== 'call' || (action.name !== 'Set' && action.name !== 'Reset')) {
        throw new UiFailure('refused_action', 'Expected @Set or @Reset.');
    }

    if (action.name === 'Reset' && action.args.length === 0) {
        return null;
    }

    if (action.args.length !== (action.name === 'Set' ? 2 : 1)) {
        throw new UiFailure('refused_action', 'Invalid state action arguments.');
    }

    const reference = action.args[0];

    if (reference.kind !== 'reference' || !local(reference.name)) {
        throw new UiFailure('refused_binding', 'The action needs a local state variable.');
    }

    return reference.name;
}

/* Whether state that starts as `initial` can hold `next`: its default fixes the type. */
export function uiStateHolds(initial: UiValue, next: UiValue): boolean {
    return Array.isArray(next) === Array.isArray(initial) && typeof next === typeof initial && (next === null) === (initial === null);
}

/* Whether `name` is local state of the block: declared with a default and never a query. */
export function uiLocalState(block: {
    readonly defaults: Readonly<Record<string, UiValue>>;
    readonly queries: Readonly<Record<string, unknown>>;
}): (name: string) => boolean {
    return (name) => Object.hasOwn(block.defaults, name) && !Object.hasOwn(block.queries, name);
}
