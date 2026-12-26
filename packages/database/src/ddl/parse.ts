import type { Engine, TableStructure } from '../protocol/index.ts';

const QUOTED: Readonly<Record<Engine, RegExp>> = {
    sqlite: /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]/g,
    mysql: /'(?:[^'\\]|\\[\s\S])*'|"[^"]*"|`[^`]*`/g
};

// The quotes match along with the comments, so a comment mark inside one is left alone.
const QUOTED_OR_COMMENT = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;

/* SQLite keeps a statement as it was typed. A MySQL server writes its own, in which a comment mark holds an option such as `INVISIBLE`. */
function withoutComments(sql: string, engine: Engine): string {
    return engine === 'mysql' ? sql : sql.replace(QUOTED_OR_COMMENT, (part) => (part.startsWith('--') || part.startsWith('/*') ? ' ' : part));
}

/* The text with every quoted part blanked to `"`, character for character, so an index holds in both. */
function unquoted(text: string, engine: Engine): string {
    return text.replace(QUOTED[engine], (part) => '"'.repeat(part.length));
}

/* The text with what is inside parentheses blanked as well, so a pattern meets only the words of the definition itself. */
export function outlineOf(text: string, engine: Engine): string {
    let depth = 0;

    return unquoted(text, engine).replace(/[\s\S]/g, (char) => {
        if (char === ')') {
            depth--;
        }

        const shown = depth === 0 ? char : '"';

        if (char === '(') {
            depth++;
        }

        return shown;
    });
}

export interface Definition {
    /* The column and constraint definitions, each as written but for its comments. */
    readonly items: readonly string[];
    /* What follows the closing parenthesis: the table options. */
    readonly tail: string;
}

export function definitionOf(ddl: string | null, engine: Engine): Definition | null {
    if (ddl === null) {
        return null;
    }

    const text = withoutComments(ddl, engine);
    const scanned = unquoted(text, engine);
    const open = scanned.indexOf('(');

    if (open < 0) {
        return null;
    }

    const items: string[] = [];
    let start = open + 1;
    let depth = 0;

    for (let i = open; i < scanned.length; i++) {
        const char = scanned[i];

        if (char === '(') {
            depth++;
        } else if (char === ')') {
            depth--;
        }

        if (depth === 0 || (char === ',' && depth === 1)) {
            items.push(text.slice(start, i).trim());
            start = i + 1;
        }

        if (depth === 0) {
            return { items, tail: text.slice(start) };
        }
    }

    return null;
}

const QUOTED_NAME = /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])/;

/* The name an item starts with, as written. */
function writtenName(item: string): string {
    return (QUOTED_NAME.exec(item) ?? /^[^\s(]*/.exec(item))![0];
}

function leadingName(item: string): string {
    const written = writtenName(item);

    if (!QUOTED_NAME.test(written)) {
        return written;
    }

    const mark = written[0]!;
    const name = written.slice(1, -1);

    return mark === '[' ? name : name.replaceAll(mark + mark, mark);
}

/* What a column definition says and the structure leaves out. No field shows it, so it travels along unchanged. */
export interface CarriedClauses {
    /* `CHARACTER SET .. COLLATE ..`; empty for a column that follows its table. */
    readonly collation: string;
    /* `ON UPDATE CURRENT_TIMESTAMP`, whose precision has to be that of the type. */
    readonly updatesClock: boolean;
    /* Such as `INVISIBLE`. */
    readonly attributes: string;
    readonly checks: string;
}

export const NO_CLAUSES: CarriedClauses = { collation: '', updatesClock: false, attributes: '', checks: '' };

export interface ColumnClauses {
    /* `null` for a column that is not computed. */
    readonly generated: string | null;
    readonly carried: CarriedClauses;
}

// A name in an outline: quoted, or bare, where SQLite takes every character beyond ASCII.
const NAME = '(?:"+|[\\w$\\u0080-\\uffff]+)';
const CONSTRAINT = `CONSTRAINT\\s+${NAME}\\s+`;

const GENERATED = /\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\("*\)(?:\s*(?:VIRTUAL|STORED|PERSISTENT)\b)?/gi;
const COLLATION = new RegExp(`\\b(?:CHARACTER\\s+SET\\s+\\w+(?:\\s+COLLATE\\s+\\w+)?|COLLATE\\s+${NAME})`, 'gi');
const ATTRIBUTE = /\b(?:INVISIBLE|SRID\s+\d+)\b/gi;
const CHECK = new RegExp(`(?:\\b${CONSTRAINT})?\\bCHECK\\s*\\("*\\)`, 'gi');
const TABLE_CHECK = new RegExp(`^(?:${CONSTRAINT})?CHECK\\s*\\(`, 'i');

function columnClausesIn(item: string, engine: Engine): ColumnClauses {
    const outline = outlineOf(item, engine);
    const written = (pattern: RegExp): string[] => [...outline.matchAll(pattern)].map((match) => item.slice(match.index, match.index + match[0].length));

    return {
        generated: written(GENERATED)[0] ?? null,
        carried: {
            collation: written(COLLATION)[0] ?? '',
            updatesClock: /\bON\s+UPDATE\s+CURRENT_TIMESTAMP\b/i.test(outline),
            attributes: written(ATTRIBUTE).join(' '),
            checks: written(CHECK).join(' ')
        }
    };
}

export function columnClausesOf(ddl: string | null, engine: Engine): ReadonlyMap<string, ColumnClauses> {
    const clauses = new Map<string, ColumnClauses>();

    for (const item of definitionOf(ddl, engine)?.items ?? []) {
        const name = leadingName(item);

        // The columns come first, so a constraint never takes the place of a column named after its keyword.
        if (!clauses.has(name)) {
            clauses.set(name, columnClausesIn(item, engine));
        }
    }

    return clauses;
}

/* The `CHECK` constraints of the table itself, each as written. */
export function tableChecksOf(ddl: string | null, engine: Engine): string[] {
    const items = definitionOf(ddl, engine)?.items ?? [];

    return items.filter((item) => TABLE_CHECK.test(outlineOf(item, engine)));
}

/* What a `UNIQUE` or `PRIMARY KEY` of an SQLite table says beyond its columns. */
export interface KeyClauses {
    /* What follows a column, such as `COLLATE NOCASE`, by its name in lower case. */
    readonly terms: ReadonlyMap<string, string>;
    /* `ON CONFLICT REPLACE`; empty without one. */
    readonly conflict: string;
    /* The column that says `PRIMARY KEY DESC` itself, in lower case. Only there does it keep an integer key from being the rowid. */
    readonly descending?: string | undefined;
}

export interface KeyDefinition extends KeyClauses {
    readonly primary: boolean;
    /* In lower case. */
    readonly columns: readonly string[];
}

const TABLE_KEY = new RegExp(`^(?:${CONSTRAINT})?(UNIQUE|PRIMARY\\s+KEY)\\s*\\(`, 'i');
const COLUMN_KEY = /\b(?:(UNIQUE)|PRIMARY\s+KEY(?:\s+(?:ASC|(DESC)))?)\b(\s+ON\s+CONFLICT\s+\w+)?/gi;
const CONFLICT = /\bON\s+CONFLICT\s+\w+/i;

/* The keys an SQLite table declares, in the order in which it makes an index for each. */
export function keysOf(ddl: string | null): KeyDefinition[] {
    const keys = (definitionOf(ddl, 'sqlite')?.items ?? []).flatMap((item): KeyDefinition[] => {
        const outline = outlineOf(item, 'sqlite');
        const kind = TABLE_KEY.exec(outline)?.[1];

        if (kind === undefined) {
            const name = leadingName(item).toLowerCase();

            return [...outline.matchAll(COLUMN_KEY)].map((match) => ({
                primary: match[1] === undefined,
                columns: [name],
                terms: new Map(),
                conflict: (match[3] ?? '').trim(),
                descending: match[2] === undefined ? undefined : name
            }));
        }

        const { items, tail } = definitionOf(item, 'sqlite')!;
        const terms = items.map((term) => [leadingName(term).toLowerCase(), term.slice(writtenName(term).length).trim()] as const);

        return [
            {
                primary: kind.toUpperCase() !== 'UNIQUE',
                columns: terms.map(([name]) => name),
                terms: new Map(terms),
                conflict: CONFLICT.exec(tail)?.[0] ?? ''
            }
        ];
    });

    const made = new Set<string>();

    // SQLite makes no second index for a key that says the same as another.
    return keys.filter(({ columns, terms }) => {
        const same = JSON.stringify(columns.map((name) => [name, (terms.get(name) ?? '').toLowerCase()]));

        return !made.has(same) && made.add(same);
    });
}

export interface ForeignKeyTiming {
    readonly columns: readonly string[];
    readonly referencedTable: string;
    /* Empty for a key that names no columns and so points at the primary key. */
    readonly referencedColumns: readonly string[];
    /* Such as `DEFERRABLE INITIALLY DEFERRED`. */
    readonly clause: string | undefined;
}

const DEFERRABLE = /\b(?:NOT\s+)?DEFERRABLE(?:\s+INITIALLY\s+(?:DEFERRED|IMMEDIATE))?\b/i;

/* Every foreign key of a table with when it is checked. A column can hold several, each from its own `REFERENCES`. */
export function foreignKeyTimingsOf(ddl: string | null, engine: Engine): ForeignKeyTiming[] {
    return (definitionOf(ddl, engine)?.items ?? []).flatMap((item) => {
        const outline = outlineOf(item, engine);
        const targets = [...outline.matchAll(/\bREFERENCES\b\s*/gi)];

        if (targets.length === 0) {
            return [];
        }

        const listed = /\bFOREIGN\s+KEY\s*\(/i.test(outline) ? definitionOf(item, engine)!.items : [item];
        const columns = listed.map(leadingName);

        return targets.map((target, at) => {
            const start = target.index + target[0].length;
            const end = targets[at + 1]?.index ?? item.length;
            const written = item.slice(start, end);
            const rest = written.slice(writtenName(written).length).trimStart();

            return {
                columns,
                referencedTable: leadingName(written),
                referencedColumns: rest.startsWith('(') ? definitionOf(rest, engine)!.items.map(leadingName) : [],
                clause: DEFERRABLE.exec(outline.slice(start, end))?.[0]
            };
        });
    });
}

/* Whether an SQLite table never hands out a rowid twice. Without the word an integer key still counts up, which is all a structure can tell. */
export function declaresAutoIncrement(ddl: string): boolean {
    return /\bAUTOINCREMENT\b/i.test(unquoted(withoutComments(ddl, 'sqlite'), 'sqlite'));
}

/* What an SQLite `CREATE INDEX` says from `ON`: the table, the columns or expressions, and the condition. */
export function indexTargetOf(sql: string): string {
    const text = withoutComments(sql, 'sqlite');

    return text.slice(outlineOf(text, 'sqlite').search(/\bON\b/i)).trim();
}

/* The `WHERE ..` of a partial SQLite index; empty for one over every row. */
export function indexConditionOf(sql: string): string {
    const text = withoutComments(sql, 'sqlite');
    const at = outlineOf(text, 'sqlite').search(/\bWHERE\b/i);

    return at < 0 ? '' : text.slice(at).trim();
}

/* What the options of a table say, in the terms of both engines; the ones an engine has no word for stay empty. */
export interface TableOptions {
    readonly engine: string;
    readonly charset: string;
    readonly collation: string;
    readonly comment: string;
    readonly withoutRowid: boolean;
    readonly strict: boolean;
}

export const NO_OPTIONS: TableOptions = { engine: '', charset: '', collation: '', comment: '', withoutRowid: false, strict: false };

// The characters `SHOW CREATE TABLE` writes as an escape; it puts a backslash before no other but itself.
const ESCAPED: Readonly<Record<string, string>> = { '0': '\0', n: '\n', r: '\r' };

export function optionsOf(structure: Pick<TableStructure, 'ddl'>, engine: Engine): TableOptions {
    const tail = definitionOf(structure.ddl, engine)?.tail ?? '';
    const outline = outlineOf(tail, engine);

    const word = (pattern: RegExp): string => pattern.exec(outline)?.[1] ?? '';

    const comment = /\bCOMMENT\s*=?\s*'((?:[^'\\]|''|\\.)*)'/i.exec(tail)?.[1] ?? '';

    return {
        engine: word(/\bENGINE\s*=\s*(\w+)/i),
        charset: word(/\b(?:DEFAULT\s+)?(?:CHARSET|CHARACTER\s+SET)\s*=?\s*(\w+)/i),
        collation: word(/\bCOLLATE\s*=?\s*(\w+)/i),
        comment: comment.replaceAll("''", "'").replace(/\\(.)/g, (_, char: string) => ESCAPED[char] ?? char),
        withoutRowid: /\bWITHOUT\s+ROWID\b/i.test(outline),
        strict: /\bSTRICT\b/i.test(outline)
    };
}
