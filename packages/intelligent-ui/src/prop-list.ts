import type { z } from 'zod';
import { uiInnerSchema, uiPropOptions, uiSchemaDef } from './normalize.ts';

export const UI_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;

interface UiPrintedEntry {
    readonly schema: { readonly shape: Readonly<Record<string, z.ZodType>> };
    readonly action?: string;
    readonly needs?: string;
    readonly text?: string;
    /* The props this version draws but no agent hears about yet, `$text` for its text, or true for a whole component. */
    readonly unannounced?: true | readonly string[];
}

/* What a prop takes, as the catalog prints it: `text`, `number`, `boolean`, `list`, `scalar`, `tone` or the values of an enum. */
function uiPropType(schema: z.ZodType): string {
    const inner = uiInnerSchema(schema);
    const def = uiSchemaDef(inner);
    const options = uiPropOptions(inner);

    if (options !== null) {
        return options.join('|') === UI_TONES.join('|') ? 'tone' : options.join('|');
    }

    switch (def.type) {
        case 'string':
            return 'text';
        case 'array':
            return 'list';
        case 'union': {
            const kinds = (def.options ?? []).map((option) => uiPropType(option));

            return kinds.includes('boolean') ? 'scalar' : [...new Set(kinds)].join('|');
        }
        default:
            return def.type;
    }
}

function defaultOf(schema: z.ZodType): string {
    const def = uiSchemaDef(schema);

    return def.type === 'default' ? ` = ${String(def.defaultValue)}` : '';
}

/*
 * The props a catalog entry accepts, its action first: an optional one marked with `?`, then what it
 * takes unless that is text, and the value it has when left out.
 */
export function uiPropList(entry: UiPrintedEntry): string[] {
    const quiet = Array.isArray(entry.unannounced) ? entry.unannounced : [];

    const props = Object.entries(entry.schema.shape)
        .filter(([key]) => !quiet.includes(key))
        .map(([key, schema]) => {
            const type = uiPropType(schema);

            return `${key}${schema.isOptional() ? '?' : ''}${type === 'text' ? '' : `: ${type}`}${defaultOf(schema)}`;
        });

    return entry.action ? [entry.action, ...props] : props;
}

/* A required prop the way an agent writes it: text bare, an enum with its values, the rest in braces. */
function writtenProp(key: string, schema: z.ZodType): string {
    const type = uiPropType(schema);

    if (type === 'text' || type === 'scalar') {
        return key;
    }

    if (uiPropOptions(schema) !== null) {
        return `${key}=${type}`;
    }

    return `${key}={${type === 'number|text' ? 'number' : type}}`;
}

/* What a component needs in the compact note: the props it cannot do without and, when its text is not the plain content, what that text is. */
export function uiRequirement(name: string, entry: UiPrintedEntry): string {
    const text = Array.isArray(entry.unannounced) && entry.unannounced.includes('$text') ? undefined : entry.text;

    const required =
        entry.needs ??
        [
            ...(entry.action ? [entry.action] : []),
            ...Object.entries(entry.schema.shape)
                .filter(([, schema]) => !schema.isOptional())
                .map(([key, schema]) => writtenProp(key, schema))
        ].join(' ');

    return `${name}${required ? ` ${required}` : ''}${text ? ` (text: ${text})` : ''}`;
}
