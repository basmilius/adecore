import { uiActionProp, uiActionTarget, uiLocalState } from './actions.ts';
import { UiBudget, UiFailure, type UiLimits } from './budget.ts';
import { isUiComponent, UI_CATALOG } from './catalog.ts';
import type { UiBlock, UiNode } from './compiler.ts';
import { copyUiValue, evaluateUiExpression, sameUiValue, type UiExpression, type UiValue } from './expression.ts';
import type { UiViewNode } from './model.ts';
import { UiState } from './state.ts';

export function uiCompiledNodes(nodes: readonly UiNode[], into = new Map<string, UiNode>()): Map<string, UiNode> {
    for (const node of nodes) {
        into.set(node.id, node);
        uiCompiledNodes(node.children, into);
    }

    return into;
}

/* Every node that drew, parents first; a node that failed or never closed hides its children too. */
export function eachDrawnNode(nodes: readonly UiViewNode[], visit: (node: UiViewNode) => void): void {
    for (const node of nodes) {
        if (node.error || !node.complete) {
            continue;
        }

        visit(node);
        eachDrawnNode(node.children, visit);
    }
}

function offered(node: UiViewNode): boolean {
    if (node.type === 'Segmented' || node.type === 'Select' || node.type === 'Radio') {
        return node.children.some((option) => option.type === 'Option' && !option.error && option.props.value === node.props.value);
    }

    if (node.type === 'Map') {
        return node.children.some((place) => place.type === 'Place' && !place.error && place.props.value === node.props.value);
    }

    if (node.type === 'Checklist') {
        const options = node.children.filter((item) => item.type === 'Item' && !item.error).map((item) => item.props.value);

        return (node.props.value as unknown[]).every((value) => options.includes(value));
    }

    return true;
}

/*
 * The value pressing a Button sets its target to, or undefined when it sets none. A Button's @Set takes
 * a literal only, so the value never depends on the state it was pressed in.
 */
function actionValue(action: UiExpression, block: UiBlock): { target: string; value: UiValue } | undefined {
    try {
        const target = uiActionTarget(action, uiLocalState(block));

        if (target === null || action.kind !== 'call') {
            return undefined;
        }

        return { target, value: action.name === 'Set' ? evaluateUiExpression(action.args[1], {}) : block.defaults[target] };
    } catch {
        return undefined;
    }
}

/*
 * The variables whose current value a visible, complete control of the evaluated tree accounts for: a bound
 * control holding it within what it offers, or an enabled Button that sets exactly that value. A submitted
 * value outside this set, and unequal to its default, is one no person could have produced on the screen.
 */
export function uiVisibleInputs(block: UiBlock, nodes: readonly UiViewNode[], scope: Readonly<Record<string, UiValue>>): Set<string> {
    const written = uiCompiledNodes(block.nodes);
    const inputs = new Set<string>();

    eachDrawnNode(nodes, (node) => {
        const source = written.get(node.sourceId ?? node.id);

        if (source && offered(node)) {
            for (const prop of Object.keys(node.bindings)) {
                if (source.bindings[prop]) {
                    inputs.add(source.bindings[prop]);
                }
            }
        }

        const actionProp = uiActionProp(node.type);
        const action = source && actionProp ? source.expressions[actionProp] : undefined;
        const pressed = action && node.props.disabled !== true ? actionValue(action, block) : undefined;

        if (pressed && sameUiValue(pressed.value, scope[pressed.target])) {
            inputs.add(pressed.target);
        }
    });

    return inputs;
}

export function uiInputValues(block: UiBlock, state: UiState): Record<string, UiValue> {
    const scope = state.scope();
    const values: Record<string, UiValue> = Object.create(null);
    const local = uiLocalState(block);

    const actionTarget = (action: UiExpression): string | null => {
        try {
            return uiActionTarget(action, local);
        } catch {
            return null;
        }
    };

    const visit = (nodes: readonly UiNode[]) => {
        for (const node of nodes) {
            if (isUiComponent(node.type) && !node.error && node.complete) {
                const entry = UI_CATALOG[node.type];

                for (const [prop, name] of Object.entries(node.bindings)) {
                    if ('binding' in entry && entry.binding === prop && local(name)) {
                        values[name] = scope[name];
                    }
                }

                const actionProp = uiActionProp(node.type);
                const target = actionProp && node.expressions[actionProp] ? actionTarget(node.expressions[actionProp]) : null;

                if (target !== null) {
                    values[target] = scope[target];
                }
            }

            visit(node.children);
        }
    };

    visit(block.nodes);

    return values;
}

/*
 * The state of a block with the readings and the input a client submitted, and the inputs that differ from their
 * default. The values are still untrusted: the caller evaluates the block and checks them against its controls.
 */
export function submittedState(
    block: UiBlock,
    input: Readonly<Record<string, unknown>>,
    queries: Readonly<Record<string, unknown>>,
    limits: Partial<UiLimits>
): { state: UiState; changed: Set<string> } {
    const values = copyUiValue(input, new UiBudget(limits)) as Record<string, UiValue>;
    const state = new UiState(block, limits);

    for (const [name, value] of Object.entries(queries)) {
        state.setQuery(name, value, block);
    }

    const allowed = uiInputValues(block, state);
    const changed = new Set<string>();

    for (const [name, value] of Object.entries(values)) {
        if (!Object.hasOwn(allowed, name)) {
            throw new UiFailure('refused_binding', 'Only declared input bindings can be submitted.');
        }

        if (!sameUiValue(value, allowed[name])) {
            state.set(name, value);
            changed.add(name);
        }
    }

    return { state, changed };
}
