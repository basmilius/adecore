import { type z } from 'zod';
import { uiActionProp, uiActionTarget, uiLocalState, uiStateHolds } from './actions.ts';
import { UI_COMPONENT_ALIASES, UI_TEXT_PROPS } from './aliases.ts';
import { safeKey, UI_LIMITS, UiBudget, UiFailure, type UiLimits } from './budget.ts';
import { isUiComponent, UI_ANNOUNCED, UI_CATALOG, UI_CATALOG_VERSION } from './catalog.ts';
import { unreadableEventTime } from './event-warning.ts';
import { evaluateUiExpression, type UiExpression, type UiValue } from './expression.ts';
import { uiChildrenFallback, uiFallback, uiPlainText } from './fallback.ts';
import { evaluateInScope } from './interpreter.ts';
import { gatherUiSections, isUiImageLine, lowerUiMarkdown, uiHasAttachedImage, uiImageSource } from './markdown.ts';
import { clipped, normalizeUiProps, uiPropsMessage, uiSchemaDef, type UiNormalEntry } from './normalize.ts';
import { aliasedProp } from './prop-alias.ts';
import type { UiBlock, UiNode, UiQuery } from './protocol.ts';
import { rethrowBudget } from './rethrow.ts';
import { parseUiSyntax, uiDiagnostic, type UiSyntaxNode } from './syntax.ts';

// The info string a fence carries when the host names none of its own.
export const UI_FENCE_LANGUAGE = 'ui';

// `images` is how many of the blocks may come from Markdown images, so pictures never take the place of a card further down.
export const UI_REPLY_LIMITS = { blocks: 16, images: 8, characters: 262144, nodes: 2048, milliseconds: 0 } as const;

// What a host reads for one block: its queries, its link targets and how often a visible block reads again.
export const UI_HOST_LIMITS = { queries: 8, links: 64, refreshMilliseconds: 10_000 } as const;

let linkTag: RegExp | undefined;

/* A cheap test for whether `text` may declare a query or name a link target, before anything is read for it. */
export function uiMayReferenceHost(text: string): boolean {
    if (text.includes('@Query')) {
        return true;
    }

    linkTag ??= new RegExp(
        `<(?:${Object.entries(UI_CATALOG)
            .filter(([, entry]) => entry.group === 'links' || 'link' in entry)
            .map(([name]) => name)
            .join('|')})\\b`
    );

    return linkTag.test(text);
}

export type { UiBlock, UiNode, UiQuery };

export interface UiCompileOptions {
    id: string;
    final?: boolean;
    limits?: Partial<UiLimits>;
    latestAttachment?: string;
    querySchemas?: Readonly<Record<string, z.ZodType>>;
    // The info string that marks a UI fence; `UI_FENCE_LANGUAGE` without one.
    fenceLanguage?: string;
    now?: () => number;
}

function isQuery(expression: UiExpression): expression is Extract<UiExpression, { kind: 'call' }> {
    return expression.kind === 'call' && expression.name === 'Query';
}

function checkQueryReferences(part: unknown, defaults: Readonly<Record<string, UiValue>>): void {
    if (!part || typeof part !== 'object') {
        return;
    }

    if ('kind' in part && part.kind === 'reference' && 'name' in part && !Object.hasOwn(defaults, String(part.name))) {
        throw new UiFailure('invalid_query', 'Query arguments may reference only declared local state.');
    }

    for (const value of Object.values(part)) {
        checkQueryReferences(value, defaults);
    }
}

function compileQuery(
    expression: Extract<UiExpression, { kind: 'call' }>,
    block: UiBlock,
    budget: UiBudget,
    querySchemas: UiCompileOptions['querySchemas']
): UiQuery {
    if (expression.args.length !== 2 || !isConstant(expression.args[0]) || expression.args[1].kind !== 'object') {
        throw new UiFailure('invalid_query', '@Query needs a literal source and an argument record.');
    }

    const querySource = evaluateUiExpression(expression.args[0], {}, budget);
    const argument = expression.args[1];
    checkQueryReferences(argument, block.defaults);
    const args = evaluateInScope(argument, block.defaults, budget);

    if (typeof querySource !== 'string' || !args || Array.isArray(args) || typeof args !== 'object') {
        throw new UiFailure('invalid_query', 'Invalid query source or argument record.');
    }

    if (!querySchemas || !Object.hasOwn(querySchemas, querySource)) {
        throw new UiFailure('unknown_query', 'The host did not register this query source.');
    }

    const checked = querySchemas[querySource].safeParse(args);

    if (!checked.success) {
        throw new UiFailure('invalid_query', 'Query arguments do not match the host schema.');
    }

    if (Object.keys(block.queries).length >= UI_HOST_LIMITS.queries) {
        throw new UiFailure('budget_exceeded', `A block may declare at most ${UI_HOST_LIMITS.queries} queries.`);
    }

    return { source: querySource, args, ...(!isConstant(argument) ? { expression: argument } : {}) };
}

function isConstant(expression: UiExpression): boolean {
    switch (expression.kind) {
        case 'literal':
            return true;
        case 'array':
            return expression.items.every(isConstant);
        case 'object':
            return expression.entries.every((entry) => isConstant(entry.value));
        case 'unary':
            return ['-', '+'].includes(expression.operator) && isConstant(expression.value);
        default:
            return false;
    }
}

const CHART_SERIES = 6;

/* How many children of these kinds a container writes, directly or inside one of the `through` components. */
function countChildren(children: readonly UiSyntaxNode[], kinds: readonly string[], through: readonly string[]): number {
    return children.reduce(
        (count, child) => count + (kinds.includes(child.type) ? 1 : 0) + (through.includes(child.type) ? countChildren(child.children, kinds, through) : 0),
        0
    );
}

/* Text and expressions written between two tags as one text, without the whitespace around it. */
function joinedWords(children: readonly UiSyntaxNode[]): UiExpression {
    const words = children.slice(children.findIndex(isWords), children.findLastIndex(isWords) + 1);

    const parts = words.map((child, i): UiExpression => {
        if (child.expression) {
            return child.expression;
        }

        const start = i === 0 ? (child.text ?? '').trimStart() : (child.text ?? '');

        return { kind: 'literal', value: i === words.length - 1 ? start.trimEnd() : start };
    });

    return {
        kind: 'call',
        name: 'Join',
        args: [
            { kind: 'array', items: parts },
            { kind: 'literal', value: '' }
        ]
    };
}

/* The keys besides `label` that hold a number in some row of a chart's data. */
function chartSeries(data: unknown): number {
    const keys = new Set<string>();

    for (const row of Array.isArray(data) ? data : []) {
        for (const [key, value] of Object.entries(row)) {
            if (key !== 'label' && typeof value === 'number') {
                keys.add(key);
            }
        }
    }

    return keys.size;
}

/* Whether a child is words written between the tags: an expression, or text that is more than whitespace. */
function isWords(child: UiSyntaxNode): boolean {
    return child.type === '$text' && (child.expression !== undefined || (child.text ?? '').trim() !== '');
}

/* The literal values the options of a control offer, also inside a Show or an Each. */
function offeredValues(children: readonly UiNode[]): UiValue[] {
    return children.flatMap((child) => {
        if (child.type === 'Show' || child.type === 'Each') {
            return offeredValues(child.children);
        }

        return child.type === 'Option' && !child.error && Object.hasOwn(child.props, 'value') ? [child.props.value] : [];
    });
}

/* The children of one parent as they are compiled: Markdown tables and tasks as components, and loose Section tags in a Sections. */
function arranged(children: readonly UiSyntaxNode[], budget: UiBudget, parent?: string): readonly UiSyntaxNode[] {
    return gatherUiSections(lowerUiMarkdown(children, parent, budget), parent, budget);
}

/* The catalog component nearest to a name nobody knows, when one is near enough to be what was meant. */
function nearestComponent(name: string): string | undefined {
    const wanted = name.toLowerCase();
    let best: { name: string; distance: number } | undefined;

    for (const candidate of UI_ANNOUNCED) {
        const distance = editDistance(wanted, candidate.toLowerCase());

        // A short name is two edits away from many others, so it has to be nearer.
        if (distance <= (wanted.length > 5 ? 2 : 1) && (best === undefined || distance < best.distance)) {
            best = { name: candidate, distance };
        }
    }

    return best?.name;
}

function editDistance(first: string, second: string): number {
    let row = Array.from({ length: second.length + 1 }, (_, i) => i);

    for (let i = 1; i <= first.length; i++) {
        const next = [i];

        for (let at = 1; at <= second.length; at++) {
            next.push(Math.min(row[at] + 1, next[at - 1] + 1, row[at - 1] + (first[i - 1] === second[at - 1] ? 0 : 1)));
        }

        row = next;
    }

    return row[second.length];
}

export function compileUiBlock(source: string, options: UiCompileOptions): UiBlock {
    const budget = new UiBudget(options.limits, options.now);

    const block: UiBlock = {
        id: options.id,
        catalogVersion: UI_CATALOG_VERSION,
        start: 0,
        end: source.length,
        complete: options.final ?? false,
        defaults: Object.create(null),
        queries: Object.create(null),
        nodes: [],
        diagnostics: [],
        fallback: ''
    };

    const diagnose = (error: unknown, start: number, end: number, nodeId?: string) => {
        if (block.diagnostics.length < budget.limits.diagnostics) {
            block.diagnostics.push(uiDiagnostic(error, start, end, nodeId));
        }
    };

    const local = uiLocalState(block);

    const unsettable = (name: string, value: UiValue, prop: string): UiFailure =>
        new UiFailure(
            'unsettable_value',
            `${name} starts as ${clipped(block.defaults[name])} and keeps that type, so it can never become ${clipped(value)}.`,
            prop
        );

    // A pressed action must set the same value whatever state it is pressed in, so a choice can check it.
    const checkedAction = (action: UiExpression): UiExpression => {
        uiActionTarget(action, local);

        if (action.kind === 'call' && action.name === 'Set' && !isConstant(action.args[1])) {
            throw new UiFailure('refused_action', '@Set in an action takes a literal value.');
        }

        return action;
    };

    // A name for the state of an input that binds none, numbered in the order of the source so it holds while the block streams.
    let implicitStates = 0;

    const implicitState = (type: string, initial: UiValue): string => {
        let name: string;

        do {
            name = `$${type.toLowerCase()}${++implicitStates}`;
        } while (Object.hasOwn(block.defaults, name) || Object.hasOwn(block.queries, name));

        block.defaults[name] = initial;

        return name;
    };

    const compile = (original: UiSyntaxNode, depth: number, parent?: string): UiNode => {
        budget.depth(depth);

        const alias = isUiComponent(original.type) || original.type === '$text' ? undefined : UI_COMPONENT_ALIASES[original.type];
        const syntax = alias === undefined ? original : { ...original, type: alias };

        const node: UiNode = {
            id: syntax.id,
            type: syntax.type,
            props: Object.create(null),
            expressions: Object.create(null),
            bindings: Object.create(null),
            children: [],
            complete: syntax.complete,
            fallback: '',
            start: syntax.start,
            end: syntax.end
        };

        let fallbackProps = node.props;
        let children = syntax.children;

        const diagnoseNode = (error: unknown) => {
            if (error instanceof UiFailure) {
                error.component ??= original.type;
            }

            diagnose(error, syntax.start, syntax.end, syntax.id);
        };

        const warn = (failure: UiFailure) => {
            if (syntax.complete) {
                diagnoseNode(failure);
            }
        };

        try {
            if (syntax.gathered) {
                warn(new UiFailure('gathered_component', 'Section belongs inside Sections; read as if it stood in one.'));
            }

            if (alias !== undefined) {
                warn(new UiFailure('renamed_component', `${original.type} is not a component; read as ${alias}.`));
            }

            if (syntax.type === '$text') {
                if (syntax.expression) {
                    node.expressions.text = syntax.expression;

                    try {
                        node.fallback = uiPlainText(evaluateInScope(syntax.expression, block.defaults, budget));
                    } catch (error) {
                        rethrowBudget(error);
                    }
                } else {
                    node.props.text = syntax.text ?? '';
                    node.fallback = syntax.text ?? '';
                }

                return node;
            }

            if (!isUiComponent(syntax.type)) {
                const nearest = nearestComponent(syntax.type);

                throw new UiFailure('unknown_component', `Unknown component ${syntax.type}.${nearest === undefined ? '' : ` Closest: ${nearest}.`}`);
            }

            const entry = UI_CATALOG[syntax.type];
            const normal: UiNormalEntry = entry;

            if ('parent' in entry) {
                const parents: readonly string[] = [entry.parent].flat();

                if (parent === undefined || !parents.includes(parent)) {
                    throw new UiFailure('invalid_parent', `${syntax.type} belongs inside ${parents.join(' or ')}.`);
                }
            }

            if (parent && isUiComponent(parent)) {
                const container = UI_CATALOG[parent];

                if (
                    'children' in container &&
                    !(container.children as readonly string[]).includes(syntax.type) &&
                    syntax.type !== 'Show' &&
                    syntax.type !== 'Each'
                ) {
                    throw new UiFailure('invalid_child', `${syntax.type} is not a child of ${parent}.`);
                }
            }

            const actionProp = uiActionProp(syntax.type);

            // What the words between the tags of this component are, when it takes any.
            const words = 'text' in entry ? entry.text : 'content' in entry ? entry.content : undefined;
            let wordsProp: string | undefined;

            Object.assign(node.props, syntax.values);

            for (const [written, expression] of Object.entries(syntax.props)) {
                safeKey(written);
                const key = aliasedProp(entry, written, syntax.props);

                if (key !== written) {
                    warn(new UiFailure('renamed_prop', `${syntax.type} takes ${key}, not ${written}; read as ${key}.`, written));
                }

                if (key === actionProp) {
                    const action = checkedAction(expression);
                    const target = uiActionTarget(action, local);
                    node.expressions[key] = action;

                    if (target !== null && action.kind === 'call' && action.name === 'Set') {
                        const value = evaluateUiExpression(action.args[1], {}, budget);

                        if (!uiStateHolds(block.defaults[target], value)) {
                            warn(unsettable(target, value, written));
                        }
                    }

                    continue;
                }

                if (!Object.hasOwn(entry.schema.shape, key)) {
                    // The words a component takes between its tags, written as a prop instead.
                    if (words !== undefined && UI_TEXT_PROPS.includes(key) && wordsProp === undefined && !children.some(isWords)) {
                        wordsProp = key;

                        const child = {
                            id: `${syntax.id}:${key}`,
                            type: '$text',
                            props: {},
                            children: [],
                            complete: true,
                            start: syntax.start,
                            end: syntax.end
                        };

                        children = [
                            isConstant(expression) ? { ...child, text: uiPlainText(evaluateUiExpression(expression, {}, budget)) } : { ...child, expression },
                            ...children
                        ];

                        warn(new UiFailure('renamed_prop', `${syntax.type} takes its ${words} between the tags, not as ${written}; read as that.`, written));

                        continue;
                    }

                    diagnoseNode(new UiFailure('refused_prop', `${syntax.type} does not accept ${written}.`, written));

                    continue;
                }

                if (isConstant(expression)) {
                    node.props[key] = evaluateUiExpression(expression, {}, budget);
                } else {
                    node.expressions[key] = expression;

                    if ('binding' in entry && entry.binding === key && expression.kind === 'reference' && local(expression.name)) {
                        node.bindings[key] = expression.name;
                    }
                }
            }

            if (syntax.type === 'Image' && node.props.generated === 'latest' && options.latestAttachment) {
                delete node.props.generated;
                node.props.attachment = options.latestAttachment;
            }

            if (actionProp !== undefined && syntax.complete && !node.expressions[actionProp]) {
                throw new UiFailure('invalid_props', `${syntax.type} needs ${actionProp}.`);
            }

            const given = (key: string) => Object.hasOwn(node.props, key) || Object.hasOwn(node.expressions, key);

            // The value of a component that takes it as a prop, written between its tags instead.
            if ('textProp' in entry && !given(entry.textProp) && syntax.complete) {
                const between = children.filter(isWords);

                if (between.length > 0 && children.every((child) => child.type === '$text')) {
                    if (between.length === 1 && between[0].expression) {
                        node.expressions[entry.textProp] = between[0].expression;
                    } else if (between.some((child) => child.expression)) {
                        node.expressions[entry.textProp] = joinedWords(children);
                    } else {
                        node.props[entry.textProp] = between
                            .map((child) => child.text ?? '')
                            .join('')
                            .trim();
                    }

                    children = [];
                    warn(new UiFailure('renamed_prop', `${syntax.type} takes ${entry.textProp} as a prop; the text between its tags was read as it.`));
                }
            }

            // An input that binds no state still holds what a person picks, in state of its own.
            if ('implicit' in entry && !given(entry.binding) && syntax.complete) {
                const name = implicitState(syntax.type, [...entry.implicit]);

                node.expressions[entry.binding] = { kind: 'reference', name };
                node.bindings[entry.binding] = name;
            }

            // Written into the block, so a client that knows no default for the prop reads the same component.
            for (const [key, schema] of Object.entries(normal.schema.shape)) {
                if (!given(key) && uiSchemaDef(schema).type === 'default') {
                    node.props[key] = schema.parse(undefined) as UiValue;
                }
            }

            const constants = normalizeUiProps(syntax.type, normal, node.props);

            node.props = Object.assign(Object.create(null), constants.props);
            constants.warnings.forEach(warn);

            let evaluated: Record<string, UiValue> = { ...node.props };
            fallbackProps = evaluated;
            let unresolved = false;

            for (const [key, expression] of Object.entries(node.expressions)) {
                if (key === actionProp) {
                    continue;
                }

                try {
                    evaluated[key] = evaluateInScope(expression, block.defaults, budget);
                } catch (error) {
                    rethrowBudget(error);
                    unresolved = true;
                }
            }

            // Each locals and live query data are only available to the client evaluator.
            if (!unresolved && syntax.complete) {
                // What state and an Each hand a prop is read as leniently as what is written, here and where the block is drawn.
                const resolved = normalizeUiProps(syntax.type, normal, evaluated);

                resolved.warnings.forEach(warn);
                evaluated = resolved.props;
                fallbackProps = evaluated;

                const parsed = entry.schema.safeParse(evaluated);

                if (!parsed.success) {
                    throw new UiFailure('invalid_props', uiPropsMessage(syntax.type, normal, evaluated, parsed.error.issues));
                }
            }

            const unreadable = !unresolved && syntax.complete && syntax.type === 'Event' ? unreadableEventTime(evaluated.at) : null;

            if (unreadable !== null) {
                diagnoseNode(unreadable);
            }

            // The catalog promises six series, one per chart color; more still reach the values a person can open.
            if (!unresolved && syntax.complete && syntax.type === 'Chart' && chartSeries(evaluated.data) > CHART_SERIES) {
                diagnoseNode(new UiFailure('too_many_series', `Chart draws up to ${CHART_SERIES} numeric series; the rest are only in its values.`));
            }

            if (syntax.complete && 'count' in entry) {
                const limit = entry.count as { min: number; max?: number };
                const most = countChildren(children, entry.children, ['Show', 'Each']);
                // Shows can hold alternatives that never draw together, so only what stands outside them is over the maximum for certain.
                const certain = countChildren(children, entry.children, ['Each']);

                if (most < limit.min || (limit.max !== undefined && certain > limit.max)) {
                    throw new UiFailure(
                        'invalid_props',
                        limit.max === undefined
                            ? `${syntax.type} needs at least ${limit.min} of ${entry.children.join(' or ')}.`
                            : `${syntax.type} takes ${limit.min} to ${limit.max} of ${entry.children.join(' or ')}.`
                    );
                }
            }

            // A Choice sends its label, so one without a label can never send; whether it closed is only known once final.
            if (syntax.type === 'Choice' && syntax.complete && !children.some((child) => child.type !== '$text' || isWords(child))) {
                throw new UiFailure('invalid_props', 'A choice needs a visible label.');
            }
        } catch (error) {
            rethrowBudget(error);
            node.error = error instanceof UiFailure ? error.code : 'invalid_props';
            diagnoseNode(error);
        }

        // The parser already diagnosed both, so they only decide how the node draws.
        if (node.error === undefined && syntax.invalid) {
            node.error = 'invalid_syntax';
        }

        if (node.error === undefined && syntax.type === 'Choice' && options.final && !syntax.complete) {
            node.error = 'unclosed_tag';
        }

        const effectiveParent = syntax.type === 'Show' || syntax.type === 'Each' ? parent : syntax.type;
        node.children = arranged(children, budget, effectiveParent).map((child) => compile(child, depth + 1, effectiveParent));

        for (const [prop, name] of node.error === undefined ? Object.entries(node.bindings) : []) {
            const offered = offeredValues(node.children).find((value) => !uiStateHolds(block.defaults[name], value));

            if (offered !== undefined) {
                warn(unsettable(name, offered, prop));
            }
        }

        const childText = uiChildrenFallback(syntax.type, fallbackProps, node.children);

        node.fallback = uiFallback(syntax.type, fallbackProps, node.children);

        // A part drawn as its text keeps the words written inside it, also where its kind reads only props.
        if (node.error !== undefined && childText.trim() !== '' && !node.fallback.includes(childText.trim())) {
            node.fallback += childText;
        }

        if (!node.fallback.trim()) {
            node.fallback = source.slice(syntax.start, Math.min(syntax.end, syntax.start + 1024));
        }

        return node;
    };

    try {
        const syntax = parseUiSyntax(source, options.id, options.final, budget);
        block.diagnostics = syntax.diagnostics;
        // Defaults first, so a query argument can read every one of them.
        const declarations = Object.entries(syntax.declarations).sort(([, left], [, right]) => Number(isQuery(left)) - Number(isQuery(right)));

        for (const [name, expression] of declarations) {
            try {
                if (isQuery(expression)) {
                    block.queries[name] = compileQuery(expression, block, budget, options.querySchemas);
                } else {
                    if (!isConstant(expression)) {
                        throw new UiFailure('invalid_default', 'State defaults must be literal JSON values.');
                    }

                    block.defaults[name] = evaluateUiExpression(expression, {}, budget);
                }
            } catch (error) {
                rethrowBudget(error);
                diagnose(error, 0, source.length);
            }
        }

        block.nodes = arranged(syntax.nodes, budget).map((node) => compile(node, 0));

        block.fallback = block.nodes
            .map((node) => node.fallback)
            .join('')
            .trim();
    } catch (error) {
        block.nodes = [];
        block.defaults = Object.create(null);
        block.queries = Object.create(null);
        block.diagnostics = [uiDiagnostic(error, 0, source.length)];
        block.fallback = source.slice(0, budget.limits.characters);
    }

    if (!block.fallback.trim()) {
        block.fallback = source.slice(0, budget.limits.characters);
    }

    return block;
}

export type UiCompilerOptions = Omit<UiCompileOptions, 'final' | 'latestAttachment'>;
export type UiCompileUpdate = Pick<UiCompileOptions, 'final' | 'latestAttachment'>;

interface CachedUiBlock {
    source: string;
    block: UiBlock;
    latestAttachment?: string;
}

export class UiCompiler {
    private readonly options: UiCompilerOptions;
    private cache = new Map<number, CachedUiBlock>();

    constructor(options: UiCompilerOptions) {
        this.options = options;
    }

    compile(text: string, update: UiCompileUpdate = {}): UiBlock[] {
        const blocks: UiBlock[] = [];
        const next = new Map<number, CachedUiBlock>();
        let fence: { marker: string; length: number; start: number; codeStart: number; ui: boolean } | null = null;
        let position = 0;
        let characters = 0;
        let nodes = 0;
        let images = 0;
        let exhausted = false;
        // The lines of Markdown images that follow each other, which stand together as one block.
        let pictures: { start: number; end: number } | null = null as { start: number; end: number } | null;
        const language = this.options.fenceLanguage ?? UI_FENCE_LANGUAGE;
        const diagnostics = this.options.limits?.diagnostics ?? UI_LIMITS.diagnostics;

        const nodeCount = (items: readonly UiNode[]): number => items.reduce((count, node) => count + 1 + nodeCount(node.children), 0);

        const rejected = (start: number, codeStart: number, codeEnd: number, end: number, complete: boolean): UiBlock => ({
            id: `${this.options.id}:ui:${start}`,
            catalogVersion: UI_CATALOG_VERSION,
            start,
            end,
            complete,
            defaults: {},
            queries: {},
            nodes: [],
            fallback: text.slice(codeStart, Math.min(codeEnd, codeStart + 4096)),
            diagnostics: [uiDiagnostic(new UiFailure('budget_exceeded', 'This reply exceeded its UI budget; remaining fences stay text.'), start, end)]
        });

        const append = (start: number, codeStart: number, codeEnd: number, end: number, closed: boolean, image = false) => {
            if (exhausted) {
                return;
            }

            if (image) {
                // One too many stays the Markdown it is, and the fences after it still compile.
                if (images >= UI_REPLY_LIMITS.images || blocks.length >= UI_REPLY_LIMITS.blocks) {
                    return;
                }

                images += 1;
            }

            if (blocks.length >= UI_REPLY_LIMITS.blocks) {
                const last = blocks.at(-1)!;

                blocks[blocks.length - 1] = {
                    ...last,
                    diagnostics: [
                        ...last.diagnostics.slice(0, diagnostics - 1),
                        uiDiagnostic(new UiFailure('budget_exceeded', 'Further UI fences stay text because this reply has too many blocks.'), start, end)
                    ]
                };

                exhausted = true;

                return;
            }

            const complete = closed || update.final === true;
            characters += codeEnd - codeStart;

            if (characters > UI_REPLY_LIMITS.characters) {
                blocks.push(rejected(start, codeStart, codeEnd, end, complete));
                exhausted = true;

                return;
            }

            const written = text.slice(codeStart, codeEnd);
            const source = image ? uiImageSource(written) : written;
            const cached = this.cache.get(start);

            const unchanged =
                !update.final &&
                cached?.source === source &&
                cached.block.end === end &&
                cached.block.complete === complete &&
                cached.latestAttachment === update.latestAttachment;

            const block = unchanged
                ? cached.block
                : compileUiBlock(source, {
                      ...this.options,
                      ...update,
                      id: `${this.options.id}:ui:${start}`,
                      final: complete
                  });

            nodes += nodeCount(block.nodes);

            if (nodes > UI_REPLY_LIMITS.nodes) {
                blocks.push(rejected(start, codeStart, codeEnd, end, complete));
                exhausted = true;

                return;
            }

            block.start = start;
            block.end = end;
            blocks.push(block);
            next.set(start, { source, block, latestAttachment: update.latestAttachment });
        };

        while (position < text.length && !exhausted) {
            const newline = text.indexOf('\n', position);
            const end = newline === -1 ? text.length : newline + 1;
            const line = text.slice(position, end);
            const opening = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);

            // The last line of a reply still arriving may go on as a sentence, so it is no line of images yet.
            if (!fence && (newline !== -1 || update.final === true) && isUiImageLine(line)) {
                pictures = { start: pictures?.start ?? position, end };
                position = end;

                continue;
            }

            if (pictures !== null && line.trim() !== '') {
                append(pictures.start, pictures.start, pictures.end, pictures.end, true, true);
                pictures = null;
            }

            if (!fence && opening) {
                fence = {
                    marker: opening[1][0],
                    length: opening[1].length,
                    start: position,
                    codeStart: position + line.length,
                    ui: opening[2].trim() === language
                };
            } else if (fence && opening && opening[1][0] === fence.marker && opening[1].length >= fence.length && !opening[2].trim()) {
                if (fence.ui) {
                    append(fence.start, fence.codeStart, position, position + line.length, true);
                }

                fence = null;
            }

            position = end;
        }

        if (fence?.ui) {
            append(fence.start, fence.codeStart, text.length, text.length, false);
        } else if (pictures !== null) {
            append(pictures.start, pictures.start, pictures.end, pictures.end, true, true);
        }

        this.cache = next;

        return blocks;
    }

    clear(): void {
        this.cache.clear();
    }
}

/* A cheap test for whether `text` opens a UI fence at all, before a compiler is worth creating. */
export function uiHasFence(text: string, fenceLanguage: string = UI_FENCE_LANGUAGE): boolean {
    const language = fenceLanguage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return new RegExp(`^ {0,3}(?:\`{3,}|~{3,})[ \\t]*${language}[ \\t]*\\r?$`, 'm').test(text);
}

/* A cheap test for whether `text` holds anything the compiler draws: a UI fence, or a Markdown image of an attachment. */
export function uiMayDraw(text: string, fenceLanguage: string = UI_FENCE_LANGUAGE): boolean {
    return uiHasAttachedImage(text) || uiHasFence(text, fenceLanguage);
}

export function compileUi(text: string, options: UiCompileOptions): UiBlock[] {
    return new UiCompiler(options).compile(text, options);
}
