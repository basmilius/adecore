import { safeKey, UiBudget, UiFailure } from './budget.ts';

export type UiValue = null | boolean | number | string | UiValue[] | { [key: string]: UiValue };

export type UiExpression =
    | { kind: 'literal'; value: UiValue }
    | { kind: 'reference'; name: string }
    | { kind: 'array'; items: UiExpression[] }
    | { kind: 'object'; entries: { key: string; value: UiExpression }[] }
    | { kind: 'member'; object: UiExpression; key: UiExpression }
    | { kind: 'unary'; operator: string; value: UiExpression }
    | { kind: 'binary'; operator: string; left: UiExpression; right: UiExpression }
    | { kind: 'call'; name: string; args: UiExpression[] };

export function copyUiValue(value: unknown, budget = new UiBudget(), depth = 0): UiValue {
    budget.depth(depth);

    if (value === null || typeof value === 'boolean') {
        return value;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === 'string') {
        return budget.string(value);
    }

    if (Array.isArray(value)) {
        const result: UiValue[] = [];

        for (let i = 0; i < value.length; i++) {
            budget.iteration();
            const descriptor = Object.getOwnPropertyDescriptor(value, String(i));

            if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
                throw new UiFailure('refused_access', 'Sparse arrays and accessors are refused.');
            }

            result.push(copyUiValue(descriptor.value, budget, depth + 1));
        }

        return result;
    }

    if (typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
        const result: Record<string, UiValue> = Object.create(null);

        for (const key of Object.keys(value)) {
            budget.iteration();
            safeKey(key);
            const descriptor = Object.getOwnPropertyDescriptor(value, key);

            if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
                throw new UiFailure('refused_access', 'Accessors are refused.');
            }

            result[key] = copyUiValue(descriptor.value, budget, depth + 1);
        }

        return result;
    }

    throw new UiFailure('invalid_value', 'Only finite JSON values are allowed.');
}

function scalarText(value: UiValue): string {
    if (value !== null && typeof value === 'object') {
        throw new UiFailure('invalid_value', 'Expected a scalar.');
    }

    return value === null ? '' : String(value);
}

function numeric(value: UiValue): number {
    if (typeof value !== 'number') {
        throw new UiFailure('invalid_value', 'Expected a number.');
    }

    return value;
}

function list(value: UiValue): UiValue[] {
    if (!Array.isArray(value)) {
        throw new UiFailure('invalid_value', 'Expected a list.');
    }

    return value;
}

function ownValue(value: UiValue, key: UiValue): UiValue {
    if (typeof key !== 'string' && typeof key !== 'number') {
        throw new UiFailure('refused_access', 'Expected a field name or an index.');
    }

    const name = safeKey(String(key));

    if (value === null || typeof value !== 'object') {
        throw new UiFailure('invalid_value', 'Expected a record or a list.');
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, name);

    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
        throw new UiFailure('refused_access', `Unknown own field ${name}.`);
    }

    return descriptor.value;
}

export function evaluateUiExpression(expression: UiExpression, variables: Readonly<Record<string, UiValue>> = {}, budget = new UiBudget()): UiValue {
    // Copy at the boundary so host objects and getters never enter the interpreter.
    const scope = copyUiValue(variables, budget) as Record<string, UiValue>;

    return evaluate(expression, scope, budget, 0);
}

/*
 * Evaluates against a scope that already holds only copied values, so the many expressions of a block
 * share one copy. What leaves the scope is copied and counted, which bounds what one block can draw from it.
 */
export function evaluateInScope(expression: UiExpression, scope: Readonly<Record<string, UiValue>>, budget: UiBudget): UiValue {
    const value = evaluate(expression, scope, budget, 0);

    // A literal is copied where it is read, and counting it twice would refuse a text at the character limit.
    return expression.kind === 'literal' ? value : copyUiValue(value, budget);
}

function evaluate(expression: UiExpression, scope: Readonly<Record<string, UiValue>>, budget: UiBudget, depth: number): UiValue {
    budget.depth(depth);
    budget.step();

    const child = (item: UiExpression, nextScope = scope) => evaluate(item, nextScope, budget, depth + 1);

    switch (expression.kind) {
        case 'literal':
            return copyUiValue(expression.value, budget);
        case 'reference':
            return ownValue(scope, expression.name);
        case 'array': {
            const result: UiValue[] = [];

            for (const item of expression.items) {
                budget.iteration();
                result.push(child(item));
            }

            return result;
        }
        case 'object': {
            const result: Record<string, UiValue> = Object.create(null);

            for (const entry of expression.entries) {
                budget.iteration();
                result[safeKey(entry.key)] = child(entry.value);
            }

            return result;
        }
        case 'member':
            return ownValue(child(expression.object), child(expression.key));
        case 'unary': {
            const value = child(expression.value);

            if (expression.operator === '!') {
                return !value;
            }

            if (expression.operator === '-') {
                return -numeric(value);
            }

            if (expression.operator === '+') {
                return numeric(value);
            }

            throw new UiFailure('invalid_expression', 'Unknown unary operator.');
        }
        case 'binary': {
            const left = child(expression.left);

            if (expression.operator === '&&') {
                return left ? child(expression.right) : left;
            }

            if (expression.operator === '||') {
                return left ? left : child(expression.right);
            }

            const right = child(expression.right);
            let result: UiValue;

            switch (expression.operator) {
                case '+':
                    result =
                        typeof left === 'string' || typeof right === 'string'
                            ? budget.string(scalarText(left) + scalarText(right))
                            : numeric(left) + numeric(right);

                    break;
                case '-':
                    result = numeric(left) - numeric(right);

                    break;
                case '*':
                    result = numeric(left) * numeric(right);

                    break;
                case '/':
                    result = numeric(left) / numeric(right);

                    break;
                case '%':
                    result = numeric(left) % numeric(right);

                    break;
                case '==':
                case '===':
                    return left === right;
                case '!=':
                case '!==':
                    return left !== right;
                case '<':
                    return numeric(left) < numeric(right);
                case '<=':
                    return numeric(left) <= numeric(right);
                case '>':
                    return numeric(left) > numeric(right);
                case '>=':
                    return numeric(left) >= numeric(right);
                default:
                    throw new UiFailure('invalid_expression', 'Unknown binary operator.');
            }

            if (typeof result === 'number' && !Number.isFinite(result)) {
                throw new UiFailure('invalid_value', 'The result must be finite.');
            }

            return result;
        }
        case 'call': {
            const args = expression.args;

            const requireArgs = (minimum: number, maximum = minimum) => {
                if (args.length < minimum || args.length > maximum) {
                    throw new UiFailure('invalid_expression', `Invalid arguments for @${expression.name}.`);
                }
            };

            switch (expression.name) {
                case 'Count': {
                    requireArgs(1);
                    const value = child(args[0]);

                    if (typeof value === 'string') {
                        budget.string(value);

                        return value.length;
                    }

                    return list(value).length;
                }
                case 'Filter': {
                    requireArgs(3);
                    const items = list(child(args[0]));
                    const variable = args[1];

                    if (variable.kind !== 'reference' || variable.name.startsWith('$') || variable.name.startsWith('@')) {
                        throw new UiFailure('invalid_expression', '@Filter needs a local name as its second argument.');
                    }

                    safeKey(variable.name);
                    const result: UiValue[] = [];

                    for (const item of items) {
                        budget.iteration();
                        const match = child(args[2], { ...scope, [variable.name]: item });

                        if (typeof match !== 'boolean') {
                            throw new UiFailure('invalid_value', '@Filter needs a boolean predicate.');
                        }

                        if (match) {
                            result.push(item);
                        }
                    }

                    return result;
                }
                case 'Sum': {
                    requireArgs(1, 2);
                    const items = list(child(args[0]));
                    const key = args.length === 2 ? child(args[1]) : null;
                    let total = 0;

                    for (const item of items) {
                        budget.iteration();
                        total += numeric(key === null ? item : ownValue(item, key));

                        if (!Number.isFinite(total)) {
                            throw new UiFailure('invalid_value', 'The sum must be finite.');
                        }
                    }

                    return total;
                }
                case 'Join': {
                    requireArgs(1, 2);
                    const items = list(child(args[0]));
                    const separator = args.length === 2 ? scalarText(child(args[1])) : ', ';
                    let result = '';

                    for (let i = 0; i < items.length; i++) {
                        budget.iteration();
                        result += budget.string((i === 0 ? '' : separator) + scalarText(items[i]));
                    }

                    return budget.string(result);
                }
                case 'Round': {
                    requireArgs(1, 2);
                    const value = numeric(child(args[0]));
                    const digits = args.length === 2 ? numeric(child(args[1])) : 0;

                    if (!Number.isInteger(digits) || digits < 0 || digits > 6) {
                        throw new UiFailure('invalid_value', 'Precision must be an integer from zero to six.');
                    }

                    const factor = 10 ** digits;
                    const result = Math.round(value * factor) / factor;

                    if (!Number.isFinite(result)) {
                        throw new UiFailure('invalid_value', 'The rounded value must be finite.');
                    }

                    return result;
                }
                case 'Query':
                    throw new UiFailure('query_only', '@Query is only allowed in a read-only variable declaration.');
                case 'Set':
                case 'Reset':
                    throw new UiFailure('action_only', 'State actions are not value expressions.');
                default:
                    throw new UiFailure('refused_call', 'Unknown helper.');
            }
        }
        default:
            throw new UiFailure('invalid_expression', 'Unknown expression.');
    }
}
