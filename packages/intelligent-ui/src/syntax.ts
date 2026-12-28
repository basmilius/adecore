import { UI_COMPONENT_ALIASES } from './aliases.ts';
import { safeKey, UiBudget, UiFailure } from './budget.ts';
import { isUiComponent } from './catalog.ts';
import { parseUiExpression, type UiExpression, type UiValue } from './expression.ts';
import type { UiDiagnostic } from './protocol.ts';
import { rethrowBudget } from './rethrow.ts';

export type { UiDiagnostic };

export interface UiSyntaxNode {
    id: string;
    type: string;
    props: Record<string, UiExpression>;
    children: UiSyntaxNode[];
    text?: string;
    expression?: UiExpression;
    complete: boolean;
    /* Set when a prop could not be read, so the node draws as its text even though its tag closed. */
    invalid?: boolean;
    /* Props the compiler made itself and counted against the budget as it did, so they are not read as an expression again. */
    values?: Record<string, UiValue>;
    /* Set on a Sections the compiler put around loose Section tags. */
    gathered?: boolean;
    start: number;
    end: number;
}

export interface UiSyntax {
    declarations: Record<string, UiExpression>;
    nodes: UiSyntaxNode[];
    diagnostics: UiDiagnostic[];
}

const WARNING_CODES = new Set([
    'refused_prop',
    'renamed_prop',
    'renamed_value',
    'renamed_component',
    'gathered_component',
    'coerced_prop',
    'dropped_prop',
    'too_many_series',
    'too_many_children',
    'unreadable_time',
    'unsettable_value'
]);

// The most of a tag that is read to tell whether it is one; longer than any component name.
const MAX_NAME = 128;

// A number or a boolean written without quotes or braces, up to what ends a prop.
const BARE_VALUE = /^(?:-?\d+(?:\.\d+)?|true|false)(?=[\s/>]|$)/;

export function uiDiagnostic(error: unknown, start: number, end: number, nodeId?: string): UiDiagnostic {
    const code = error instanceof UiFailure ? error.code : 'invalid_syntax';

    return {
        code,
        ...(WARNING_CODES.has(code) ? { severity: 'warning' as const } : {}),
        message: error instanceof Error ? error.message : 'Invalid UI syntax.',
        start,
        end,
        ...(nodeId ? { nodeId } : {}),
        ...(error instanceof UiFailure && error.component !== undefined ? { component: error.component } : {}),
        ...(error instanceof UiFailure && error.prop !== undefined ? { prop: error.prop } : {})
    };
}

class UiParser {
    private position = 0;
    private readonly result: UiSyntax = { declarations: Object.create(null), nodes: [], diagnostics: [] };
    private readonly stack: UiSyntaxNode[] = [];
    private readonly source: string;
    private readonly id: string;
    private readonly final: boolean;
    private readonly budget: UiBudget;

    constructor(source: string, id: string, final: boolean, budget: UiBudget) {
        this.source = source;
        this.id = id;
        this.final = final;
        this.budget = budget;

        if (source.length > budget.limits.characters) {
            throw new UiFailure('budget_exceeded', 'The block is too long.');
        }
    }

    parse(): UiSyntax {
        this.declarations();

        while (this.position < this.source.length) {
            this.budget.step();
            this.budget.depth(this.stack.length);
            const start = this.position;

            try {
                if (this.source[this.position] === '<' && this.opensTag()) {
                    this.tag();
                } else if (this.source[this.position] === '{') {
                    const body = this.balanced();
                    const node = this.node('$text', start);
                    node.complete = body.complete;

                    if (body.complete) {
                        node.expression = parseUiExpression(body.value, this.budget);
                    }

                    this.append(node);
                } else {
                    do {
                        this.position += 1;
                        this.budget.step();
                    } while (
                        this.position < this.source.length &&
                        this.source[this.position] !== '{' &&
                        !(this.source[this.position] === '<' && this.opensTag())
                    );

                    const value = this.source.slice(start, this.position);

                    if (value.trim() || !/[\r\n]/.test(value)) {
                        const node = this.node('$text', start);
                        node.text = value;
                        this.append(node);
                    }
                }
            } catch (error) {
                rethrowBudget(error);
                this.diagnose(error, start);

                if (this.position <= start) {
                    this.position = start + 1;
                }

                while (this.position < this.source.length && this.source[this.position] !== '\n' && this.source[this.position] !== '<') {
                    this.position += 1;
                    this.budget.step();
                }
            }
        }

        for (const node of this.stack) {
            node.end = this.source.length;

            if (this.final) {
                this.diagnose(new UiFailure('unclosed_tag', `The ${node.type} tag is not closed.`), node.start, node.id);
            }
        }

        return this.result;
    }

    private declarations(): void {
        while (true) {
            this.whitespace();

            if (this.source[this.position] !== '$') {
                return;
            }

            const start = this.position;
            const declaration = /^\$([A-Za-z_][A-Za-z_\d]*)\s*=/.exec(this.source.slice(start));

            if (!declaration) {
                if (this.final) {
                    this.diagnose(new UiFailure('invalid_declaration', 'Expected $name = value.'), start);
                }

                this.position = this.source.length;

                return;
            }

            const name = `$${safeKey(declaration[1])}`;
            this.position += declaration[0].length;
            const valueStart = this.position;
            let depth = 0;

            while (this.position < this.source.length) {
                this.budget.step();
                const character = this.source[this.position];

                if (character === '"' || character === "'") {
                    this.quoted();

                    continue;
                }

                if (['[', '{', '('].includes(character)) {
                    depth += 1;
                    this.budget.depth(depth);
                } else if ([']', '}', ')'].includes(character)) {
                    depth -= 1;
                } else if (character === '\n' && depth <= 0) {
                    break;
                }

                this.position += 1;
            }

            try {
                if (Object.hasOwn(this.result.declarations, name)) {
                    throw new UiFailure('duplicate_declaration', `Duplicate variable ${name}.`);
                }

                const value = this.source.slice(valueStart, this.position).trim();
                this.result.declarations[name] = parseUiExpression(value, this.budget);
            } catch (error) {
                rethrowBudget(error);

                if (this.final || this.position < this.source.length) {
                    this.diagnose(error, start);
                }
            }
        }
    }

    /*
     * Whether the `<` here starts a tag. A comparison and the type argument in `Array<string>` are words:
     * a name no component has, right behind another word or in lower case with nothing like a prop after
     * it, that is never closed.
     */
    private opensTag(): boolean {
        const rest = this.source.slice(this.position, this.position + MAX_NAME);
        const match = /^<(\/?)([A-Za-z][A-Za-z\d]*)?/.exec(rest)!;
        const [head, slash, name] = match;

        if (name === undefined) {
            return this.position + head.length === this.source.length && !this.final;
        }

        // More of the name may still arrive.
        if ((this.position + head.length === this.source.length && !this.final) || isUiComponent(name) || Object.hasOwn(UI_COMPONENT_ALIASES, name)) {
            return true;
        }

        if (slash !== '') {
            return this.stack.some((node) => node.type === name);
        }

        const argument = /\w/.test(this.source[this.position - 1] ?? '') || (/^[a-z]/.test(name) && /^\s*[>,[|&.<)]/.test(rest.slice(head.length)));

        return !argument || this.closingTag(name) !== null;
    }

    private tag(): void {
        const start = this.position++;
        const closing = this.source[this.position] === '/';

        if (closing) {
            this.position += 1;
        }

        const match = /^[A-Za-z][A-Za-z\d]*/.exec(this.source.slice(this.position));

        if (!match) {
            if (!this.final && this.position === this.source.length) {
                return;
            }

            throw new UiFailure('invalid_tag', 'Expected a component name.');
        }

        this.position += match[0].length;

        if (closing) {
            this.whitespace();

            if (!this.closeBracket()) {
                return;
            }

            const index = this.stack.findLastIndex((node) => node.type === match[0]);

            if (index === -1) {
                throw new UiFailure('unmatched_tag', `Unexpected closing tag ${match[0]}.`);
            }

            for (const node of this.stack.splice(index)) {
                node.end = this.position;
                node.complete = node.type === match[0];

                if (!node.complete) {
                    this.diagnose(new UiFailure('unclosed_tag', `The ${node.type} tag is not closed.`), node.start, node.id);
                }
            }

            return;
        }

        const node = this.node(match[0], start);
        node.complete = false;
        this.append(node);

        while (this.position < this.source.length) {
            this.whitespace();

            if (this.source.startsWith('/>', this.position)) {
                this.position += 2;
                node.complete = true;
                node.end = this.position;

                return;
            }

            if (this.source[this.position] === '>') {
                this.position += 1;

                if (node.type === 'CodeBlock') {
                    const contentStart = this.position;
                    const close = this.closingTag('CodeBlock');
                    this.position = close?.index ?? this.source.length;
                    const text = this.node('$text', contentStart);
                    text.text = this.source.slice(contentStart, this.position);
                    node.children.push(text);

                    if (close) {
                        this.position += close[0].length;
                        node.complete = true;
                    } else if (this.final) {
                        this.diagnose(new UiFailure('unclosed_tag', 'The CodeBlock tag is not closed.'), start, node.id);
                    }

                    node.end = this.position;

                    return;
                }

                // A tag that lost a prop and has no closing tag anywhere after it was meant to close itself.
                if (node.invalid && this.final && !this.closingTag(node.type)) {
                    node.complete = true;
                    node.end = this.position;

                    return;
                }

                this.stack.push(node);

                return;
            }

            const propStart = this.position;

            try {
                if (!this.prop(node)) {
                    return;
                }
            } catch (error) {
                rethrowBudget(error);
                this.diagnose(error, propStart, node.id);
                node.invalid = true;
                this.skipToken();
            }
        }

        node.end = this.position;

        if (this.final) {
            this.diagnose(new UiFailure('unclosed_tag', `The ${node.type} tag is incomplete.`), start, node.id);
        }
    }

    /* Reads one prop into the node; false while a streaming prop waits for more text. */
    private prop(node: UiSyntaxNode): boolean {
        // At the end of the text the tag waits while it streams, and is reported incomplete once final.
        if (this.position === this.source.length) {
            return false;
        }

        const prop = /^[A-Za-z_][A-Za-z_\d]*/.exec(this.source.slice(this.position));

        if (!prop) {
            throw new UiFailure('invalid_prop', 'Expected a named prop.');
        }

        const name = safeKey(prop[0]);
        this.position += name.length;
        this.whitespace();

        if (this.position === this.source.length && !this.final) {
            return false;
        }

        if (this.source[this.position] !== '=') {
            // A bare name is true, as in JSX.
            this.assign(node, name, 'true');

            return true;
        }

        this.position += 1;
        this.whitespace();
        let value: string;

        if (this.source[this.position] === '{') {
            const body = this.balanced();

            if (!body.complete) {
                return false;
            }

            value = body.value;
        } else {
            const quote = this.source[this.position];
            const bare = quote === '"' || quote === "'" ? null : BARE_VALUE.exec(this.source.slice(this.position));

            if (bare) {
                // More of the number may still arrive.
                if (!this.final && this.position + bare[0].length === this.source.length) {
                    return false;
                }

                this.assign(node, name, bare[0]);
                this.position += bare[0].length;

                return true;
            }

            if (quote !== '"' && quote !== "'") {
                if (!this.final && this.position === this.source.length) {
                    return false;
                }

                throw new UiFailure('invalid_prop', `Write ${name}="text", or ${name}={value} for a number, a boolean, a list or an expression.`);
            }

            const valueStart = this.position;
            const { closed, escaped } = this.quoted();

            if (!closed && !this.final) {
                value = this.source.slice(valueStart, this.position);

                if (escaped) {
                    value = value.slice(0, -1);
                }

                try {
                    node.props[name] = parseUiExpression(`${value}${quote}`, this.budget);
                } catch (error) {
                    rethrowBudget(error);
                }

                node.end = this.position;

                return false;
            }

            value = this.source.slice(valueStart, this.position);
        }

        this.assign(node, name, value);

        return true;
    }

    private assign(node: UiSyntaxNode, name: string, value: string): void {
        if (Object.hasOwn(node.props, name)) {
            throw new UiFailure('duplicate_prop', `Duplicate prop ${name}.`);
        }

        node.props[name] = parseUiExpression(value, this.budget);
    }

    /* Skips a prop that could not be read, up to the next space or the end of its tag, so only that prop is lost. */
    private skipToken(): void {
        let depth = 0;

        while (this.position < this.source.length) {
            this.budget.step();
            const character = this.source[this.position];

            if (character === '"' || character === "'") {
                this.quoted();

                continue;
            }

            if (character === '{') {
                depth += 1;
            } else if (character === '}') {
                depth = Math.max(0, depth - 1);
            } else if (depth === 0 && (/\s/.test(character) || character === '>' || this.source.startsWith('/>', this.position))) {
                break;
            }

            this.position += 1;
        }
    }

    private balanced(): { value: string; complete: boolean } {
        const start = ++this.position;
        let depth = 1;

        while (this.position < this.source.length) {
            this.budget.step();
            const character = this.source[this.position];

            if (character === '"' || character === "'") {
                this.quoted();

                continue;
            }

            this.position += 1;

            if (character === '{') {
                depth += 1;
                this.budget.depth(depth);
            } else if (character === '}' && --depth === 0) {
                return { value: this.source.slice(start, this.position - 1), complete: true };
            }
        }

        if (this.final) {
            throw new UiFailure('incomplete_expression', 'The expression is not closed.');
        }

        return { value: this.source.slice(start), complete: false };
    }

    /* Reads the string whose quote is next, past its closing quote or to the end of the source. */
    private quoted(): { closed: boolean; escaped: boolean } {
        const quote = this.source[this.position++];
        let escaped = false;

        while (this.position < this.source.length) {
            this.budget.step();
            const character = this.source[this.position++];

            if (escaped) {
                escaped = false;
            } else if (character === '\\') {
                escaped = true;
            } else if (character === quote) {
                return { closed: true, escaped };
            }
        }

        return { closed: false, escaped };
    }

    /* The next closing tag for this type, written the way `tag` accepts one: whitespace may stand before its `>`. */
    private closingTag(type: string): RegExpExecArray | null {
        const closing = new RegExp(`</${type}\\s*>`, 'g');
        closing.lastIndex = this.position;

        return closing.exec(this.source);
    }

    private whitespace(): void {
        while (this.position < this.source.length && /\s/.test(this.source[this.position])) {
            this.position += 1;
            this.budget.step();
        }
    }

    private closeBracket(): boolean {
        if (this.source[this.position] !== '>') {
            if (!this.final && this.position === this.source.length) {
                return false;
            }

            throw new UiFailure('invalid_syntax', 'Expected >.');
        }

        this.position += 1;

        return true;
    }

    private node(type: string, start: number): UiSyntaxNode {
        this.budget.node();

        return { id: `${this.id}:${start}`, type, props: Object.create(null), children: [], complete: true, start, end: this.position };
    }

    private append(node: UiSyntaxNode): void {
        (this.stack.at(-1)?.children ?? this.result.nodes).push(node);
    }

    private diagnose(error: unknown, start: number, nodeId?: string): void {
        if (this.result.diagnostics.length < this.budget.limits.diagnostics) {
            this.result.diagnostics.push(uiDiagnostic(error, start, this.position, nodeId));
        }
    }
}

export function parseUiSyntax(source: string, id: string, final = false, budget = new UiBudget()): UiSyntax {
    return new UiParser(source, id, final, budget).parse();
}
