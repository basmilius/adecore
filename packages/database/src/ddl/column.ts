import { NUMERIC_TEXT, sqlLiteral } from '../sql.ts';
import { quote, type Dialect } from './dialect.ts';
import type { ColumnDraft } from './draft.ts';
import { outlineOf } from './parse.ts';

const STRING = /^'(?:[^']|'')*'$/;
const KEYWORD = /^(?:NULL|TRUE|FALSE|CURRENT_TIMESTAMP(?:\(\d*\))?|LOCALTIME(?:STAMP)?(?:\(\d*\))?|NOW\(\d*\))$/i;

/*
 * The text after `DEFAULT`. A literal, `CURRENT_TIMESTAMP` and MySQL's other names for it stand as
 * written; any other expression goes in parentheses, which SQLite and MySQL 8 need for one that is not constant.
 */
export function defaultClause({ engine }: Dialect, expression: string): string {
    const text = expression.trim();

    if (NUMERIC_TEXT.test(text) || STRING.test(text) || KEYWORD.test(text)) {
        return text;
    }

    return /^\("*\)$/.test(outlineOf(text, engine)) ? text : `(${text})`;
}

const TEXT_TYPE = /^(?:(?:var)?char|(?:tiny|medium|long)?text|enum|set)\b/i;
const OWN_COLLATION = /\b(?:COLLATE|CHARSET|CHARACTER\s+SET)\b/i;

/* The collation it had, unless the type it has now names one or, on MySQL, takes none. */
function collationSql(dialect: Dialect, { type, carried }: ColumnDraft): string {
    const applies = !OWN_COLLATION.test(type) && (dialect.engine === 'sqlite' || TEXT_TYPE.test(type));

    return applies ? carried.collation : '';
}

/* `ON UPDATE CURRENT_TIMESTAMP` in the precision of the type, or MySQL refuses it. */
function clockSql({ type, carried }: ColumnDraft): string {
    return carried.updatesClock && /^(?:timestamp|datetime)\b/i.test(type) ? `ON UPDATE CURRENT_TIMESTAMP${/\(\d+\)/.exec(type)?.[0] ?? ''}` : '';
}

const QUOTED_PART = /'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*"|`(?:[^`]|``)*`/g;

/*
 * Only MariaDB keeps a check inside the column, as it does for `json`, and its rename leaves the old name in there.
 * Quoted parts are taken whole, so a text value that spells the name keeps it.
 */
function mysqlChecksSql(dialect: Dialect, column: ColumnDraft): string {
    const { originalName, name, carried } = column;

    if (originalName === null) {
        return carried.checks;
    }

    const before = quote(dialect, originalName);

    return carried.checks.replace(QUOTED_PART, (part) => (part === before ? quote(dialect, name) : part));
}

interface ColumnSqlOptions {
    /* SQLite only: the column is the whole primary key, which an `AUTOINCREMENT` has to be declared on. */
    readonly inlinePrimaryKey?: boolean;
}

export function columnSpecSql(dialect: Dialect, column: ColumnDraft, { inlinePrimaryKey = false }: ColumnSqlOptions = {}): string {
    const mysql = dialect.engine === 'mysql';
    const parts: string[] = [];

    if (column.type !== '') {
        parts.push(column.type);
    }

    parts.push(collationSql(dialect, column));

    if (column.generated && column.generatedClause !== null) {
        parts.push(column.generatedClause);
    }

    if (inlinePrimaryKey) {
        parts.push('PRIMARY KEY AUTOINCREMENT');
    }

    // MariaDB takes neither NULL nor NOT NULL after the expression of a computed column.
    const statesNullability = !(column.generated && dialect.flavor === 'mariadb');

    if (statesNullability && !column.nullable) {
        parts.push('NOT NULL');
    } else if (statesNullability && mysql) {
        // MySQL gives a TIMESTAMP column NOT NULL unless it is told otherwise.
        parts.push('NULL');
    }

    if (!column.generated) {
        if (column.defaultValue !== null && column.defaultValue.trim() !== '') {
            parts.push(`DEFAULT ${defaultClause(dialect, column.defaultValue)}`);
        }

        if (mysql) {
            parts.push(clockSql(column));
        }

        if (mysql && column.autoIncrement) {
            parts.push('AUTO_INCREMENT');
        }
    }

    if (mysql && column.comment !== '') {
        parts.push(`COMMENT ${sqlLiteral('mysql', column.comment)}`);
    }

    if (mysql) {
        parts.push(column.carried.attributes, mysqlChecksSql(dialect, column));
    } else {
        parts.push(column.carried.checks);
    }

    return parts.filter((part) => part !== '').join(' ');
}

export function columnSql(dialect: Dialect, column: ColumnDraft, options?: ColumnSqlOptions): string {
    return `${quote(dialect, column.name)} ${columnSpecSql(dialect, column, options)}`.trimEnd();
}

/* A type without its case and spacing, except inside the values of an `ENUM` or a `SET`. */
function typeKey(type: string): string {
    return type.trim().replace(/'(?:[^'\\]|\\.)*'|[^']+/g, (part) => (part.startsWith("'") ? part : part.toLowerCase().replace(/\s+/g, ' ')));
}

/* Whether two columns are defined alike, whatever their names. SQLite keeps no comments, so they never differ there. */
export function sameDefinition(dialect: Dialect, left: ColumnDraft, right: ColumnDraft): boolean {
    return (
        typeKey(left.type) === typeKey(right.type) &&
        left.nullable === right.nullable &&
        (left.defaultValue ?? '').trim() === (right.defaultValue ?? '').trim() &&
        left.autoIncrement === right.autoIncrement &&
        (dialect.engine === 'sqlite' || left.comment === right.comment) &&
        left.generatedClause === right.generatedClause
    );
}
