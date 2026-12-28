import { uiActionTarget, uiStateHolds } from './actions.ts';
import { UiBudget, UiFailure, type UiLimits } from './budget.ts';
import type { UiBlock } from './compiler.ts';
import { copyUiValue, evaluateUiExpression, sameUiValue, type UiExpression, type UiValue } from './expression.ts';

export class UiState {
    private id = '';
    private defaults: Record<string, UiValue> = Object.create(null);
    private values: Record<string, UiValue> = Object.create(null);
    private queries: Record<string, UiValue> = Object.create(null);
    private querySignatures: Record<string, string> = Object.create(null);
    private readonly listeners = new Set<() => void>();
    private revision = 0;
    private readonly limits: Partial<UiLimits>;

    constructor(block: UiBlock, limits: Partial<UiLimits> = {}) {
        this.limits = limits;
        this.sync(block);
    }

    sync(block: UiBlock): void {
        const defaults = copyUiValue(block.defaults, new UiBudget(this.limits)) as Record<string, UiValue>;

        if (this.id !== block.id) {
            this.values = Object.create(null);
            this.queries = Object.create(null);
        }

        for (const [name, value] of Object.entries(defaults)) {
            if (this.id !== block.id || !Object.hasOwn(this.defaults, name) || !sameUiValue(this.defaults[name], value)) {
                this.values[name] = value;
            }
        }

        for (const name of Object.keys(this.values)) {
            if (!Object.hasOwn(defaults, name)) {
                delete this.values[name];
            }
        }

        for (const name of Object.keys(this.queries)) {
            if (!Object.hasOwn(block.queries, name) || this.querySignatures[name] !== JSON.stringify(block.queries[name])) {
                delete this.queries[name];
            }
        }

        this.querySignatures = Object.create(null);

        for (const [name, query] of Object.entries(block.queries)) {
            this.querySignatures[name] = JSON.stringify(query);
        }

        this.id = block.id;
        this.defaults = defaults;
    }

    snapshot(): number {
        return this.revision;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);

        return () => this.listeners.delete(listener);
    }

    scope(): Readonly<Record<string, UiValue>> {
        return copyUiValue({ ...this.values, ...this.queries }, new UiBudget(this.limits)) as Record<string, UiValue>;
    }

    set(name: string, value: unknown): void {
        if (!Object.hasOwn(this.defaults, name)) {
            throw new UiFailure('refused_binding', 'Only declared local state can be changed.');
        }

        const next = copyUiValue(value, new UiBudget(this.limits));

        if (!uiStateHolds(this.defaults[name], next)) {
            throw new UiFailure('invalid_value', 'The state type cannot change.');
        }

        this.values[name] = next;
        this.changed();
    }

    setQuery(name: string, value: unknown, block: UiBlock): void {
        if (block.id !== this.id || !Object.hasOwn(block.queries, name) || this.querySignatures[name] !== JSON.stringify(block.queries[name])) {
            throw new UiFailure('refused_query', 'The query must belong to this block.');
        }

        this.queries[name] = copyUiValue(value, new UiBudget(this.limits));
        this.changed();
    }

    run(action: UiExpression): void {
        const target = uiActionTarget(action, (name) => Object.hasOwn(this.defaults, name));

        if (target === null) {
            this.values = copyUiValue(this.defaults, new UiBudget(this.limits)) as Record<string, UiValue>;
            this.changed();
        } else if (action.kind === 'call' && action.name === 'Set') {
            this.set(target, evaluateUiExpression(action.args[1], this.scope(), new UiBudget(this.limits)));
        } else {
            this.set(target, this.defaults[target]);
        }
    }

    private changed(): void {
        this.revision += 1;

        for (const listener of this.listeners) {
            listener();
        }
    }
}
