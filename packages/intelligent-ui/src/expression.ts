import { safeKey, UiBudget, UiFailure } from './budget.ts';
import type { UiExpression, UiValue } from './interpreter.ts';

export { copyUiValue, evaluateUiExpression, type UiExpression, type UiValue } from './interpreter.ts';

interface Token {
    type: 'string' | 'number' | 'name' | 'symbol' | 'end';
    value: string;
}

const PRECEDENCE: Readonly<Record<string, number>> = {
    '||': 1,
    '&&': 2,
    '==': 3,
    '!=': 3,
    '===': 3,
    '!==': 3,
    '<': 4,
    '<=': 4,
    '>': 4,
    '>=': 4,
    '+': 5,
    '-': 5,
    '*': 6,
    '/': 6,
    '%': 6
};

const HELPERS = new Set(['Count', 'Filter', 'Sum', 'Join', 'Round', 'Query', 'Set', 'Reset']);
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '"': '"', "'": "'", '/': '/' };

class ExpressionParser {
    private position = 0;
    private token: Token;
    private readonly source: string;
    private readonly budget: UiBudget;

    constructor(source: string, budget: UiBudget) {
        this.source = source;
        this.budget = budget;

        if (source.length > budget.limits.stringLength) {
            throw new UiFailure('budget_exceeded', 'The expression is too long.');
        }

        this.token = this.read();
    }

    parse(): UiExpression {
        const expression = this.expression(0, 0);

        if (this.token.type !== 'end') {
            throw new UiFailure('invalid_expression', `Unexpected token ${this.token.value}.`);
        }

        return expression;
    }

    /* Whether the current token is this symbol, and not a string that holds the same text. */
    private at(symbol: string): boolean {
        return this.token.type === 'symbol' && this.token.value === symbol;
    }

    private take(symbol?: string): Token {
        const token = this.token;

        if (symbol !== undefined && !this.at(symbol)) {
            throw new UiFailure('invalid_expression', `Expected ${symbol}.`);
        }

        this.token = this.read();

        return token;
    }

    private expression(minimum: number, depth: number): UiExpression {
        this.budget.depth(depth);
        this.budget.node();
        let left = this.primary(depth + 1);

        while (true) {
            const operator = this.token.value;
            const precedence = this.token.type === 'symbol' && Object.hasOwn(PRECEDENCE, operator) ? PRECEDENCE[operator] : 0;

            if (precedence === 0 || precedence < minimum) {
                break;
            }

            this.take();
            this.budget.node();
            left = { kind: 'binary', operator, left, right: this.expression(precedence + 1, depth + 1) };
        }

        return left;
    }

    private primary(depth: number): UiExpression {
        const token = this.take();
        let result: UiExpression;

        if (token.type === 'number') {
            const value = Number(token.value);

            if (!Number.isFinite(value)) {
                throw new UiFailure('invalid_expression', 'Numbers must be finite.');
            }

            result = { kind: 'literal', value };
        } else if (token.type === 'string') {
            result = { kind: 'literal', value: token.value };
        } else if (token.value === '!' || token.value === '-' || token.value === '+') {
            result = { kind: 'unary', operator: token.value, value: this.expression(7, depth) };
        } else if (token.value === '(') {
            result = this.expression(0, depth);
            this.take(')');
        } else if (token.value === '[') {
            result = { kind: 'array', items: this.list(']', depth) };
        } else if (token.value === '{') {
            const entries: { key: string; value: UiExpression }[] = [];
            const keys = new Set<string>();

            while (!this.at('}')) {
                const key = this.take();

                if (key.type !== 'name' && key.type !== 'string') {
                    throw new UiFailure('invalid_expression', 'Expected an object key.');
                }

                safeKey(key.value);

                if (keys.has(key.value)) {
                    throw new UiFailure('invalid_expression', 'Duplicate object key.');
                }

                keys.add(key.value);
                this.take(':');
                entries.push({ key: key.value, value: this.expression(0, depth) });

                if (!this.at(',')) {
                    break;
                }

                this.take(',');
            }

            this.take('}');
            result = { kind: 'object', entries };
        } else if (token.type === 'name' && token.value.startsWith('@')) {
            const name = token.value.slice(1);

            if (!HELPERS.has(name)) {
                throw new UiFailure('refused_call', `Unknown helper @${name}.`);
            }

            this.take('(');
            result = { kind: 'call', name, args: this.list(')', depth) };
        } else if (token.type === 'name' && ['true', 'false', 'null'].includes(token.value)) {
            result = { kind: 'literal', value: token.value === 'null' ? null : token.value === 'true' };
        } else if (token.type === 'name') {
            result = { kind: 'reference', name: safeKey(token.value) };
        } else {
            throw new UiFailure('invalid_expression', `Unexpected token ${token.value}.`);
        }

        while (this.at('.') || this.at('[')) {
            this.budget.depth(++depth);
            this.budget.node();

            if (this.take().value === '.') {
                const key = this.take();

                if (key.type !== 'name' || key.value.startsWith('$') || key.value.startsWith('@')) {
                    throw new UiFailure('invalid_expression', 'Expected a field name.');
                }

                result = { kind: 'member', object: result, key: { kind: 'literal', value: safeKey(key.value) } };
            } else {
                const key = this.expression(0, depth);
                this.take(']');
                result = { kind: 'member', object: result, key };
            }
        }

        return result;
    }

    /* Expressions separated by commas up to `close`, which it takes too. */
    private list(close: string, depth: number): UiExpression[] {
        const items: UiExpression[] = [];

        while (!this.at(close)) {
            items.push(this.expression(0, depth));

            if (!this.at(',')) {
                break;
            }

            this.take(',');
        }

        this.take(close);

        return items;
    }

    private read(): Token {
        this.budget.step();

        while (/\s/.test(this.source[this.position] ?? '') && this.position < this.source.length) {
            this.position += 1;
            this.budget.step();
        }

        if (this.position === this.source.length) {
            return { type: 'end', value: '' };
        }

        const rest = this.source.slice(this.position);
        const first = rest[0];

        if (first === '"' || first === "'") {
            this.position += 1;
            let value = '';
            let closed = false;

            while (this.position < this.source.length) {
                this.budget.step();
                let character = this.source[this.position++];

                if (character === first) {
                    closed = true;

                    break;
                }

                if (character === '\\') {
                    character = this.source[this.position++];

                    if (character === 'u') {
                        const hex = this.source.slice(this.position, this.position + 4);

                        if (!/^[a-f\d]{4}$/i.test(hex)) {
                            throw new UiFailure('invalid_expression', 'Invalid Unicode escape.');
                        }

                        value += String.fromCharCode(Number.parseInt(hex, 16));
                        this.position += 4;
                    } else if (Object.hasOwn(ESCAPES, character)) {
                        value += ESCAPES[character];
                    } else {
                        throw new UiFailure('invalid_expression', 'Invalid string escape.');
                    }
                } else {
                    value += character;
                }
            }

            if (!closed) {
                throw new UiFailure('incomplete_expression', 'The string is not closed.');
            }

            return { type: 'string', value: this.budget.string(value) };
        }

        const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);

        if (numeric) {
            this.position += numeric[0].length;

            return { type: 'number', value: numeric[0] };
        }

        const name = /^[$@]?[A-Za-z_][A-Za-z_\d]*/.exec(rest);

        if (name) {
            this.position += name[0].length;

            return { type: 'name', value: name[0] };
        }

        const symbol = /^(?:===|!==|==|!=|<=|>=|&&|\|\||[()[\]{},.:!+*/%<>-])/.exec(rest);

        if (symbol) {
            this.position += symbol[0].length;

            return { type: 'symbol', value: symbol[0] };
        }

        throw new UiFailure('invalid_expression', `Unexpected character ${first}.`);
    }
}

export function parseUiExpression(source: string, budget = new UiBudget()): UiExpression {
    return new ExpressionParser(source, budget).parse();
}

/* Deep equality of two values, regardless of the order their record keys were written in. */
export function sameUiValue(first: UiValue, second: UiValue): boolean {
    if (first === second) {
        return true;
    }

    if (first === null || second === null || typeof first !== 'object' || typeof second !== 'object' || Array.isArray(first) !== Array.isArray(second)) {
        return false;
    }

    if (Array.isArray(first) && Array.isArray(second)) {
        return first.length === second.length && first.every((item, i) => sameUiValue(item, second[i]));
    }

    const left = first as Record<string, UiValue>;
    const right = second as Record<string, UiValue>;
    const keys = Object.keys(left);

    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameUiValue(left[key], right[key]));
}
