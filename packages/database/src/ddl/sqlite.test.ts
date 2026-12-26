import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import type { TableStructure } from '../protocol/index.ts';
import { addedColumn, columnInfo } from '../testing/stub.ts';
import { alterTableSql, createTableSql, dialectOf, draftOf, emptyDraft, type ColumnDraft, type TableDraft } from './index.ts';

const sqlite = dialectOf({ flavor: 'sqlite', version: '3.45.1' });

const structure: TableStructure = {
    schema: 'main',
    name: 'notes',
    kind: 'table',
    columns: [
        columnInfo('id', 'INTEGER', { nullable: false, autoIncrement: true }),
        columnInfo('title', 'TEXT', { nullable: false }),
        columnInfo('body', 'TEXT'),
        columnInfo('author_id', 'INTEGER')
    ],
    primaryKey: ['id'],
    rowKey: ['id'],
    indexes: [
        { name: 'idx_title', columns: ['title'], unique: false, primary: false },
        { name: 'sqlite_autoindex_notes_1', columns: ['body'], unique: true, primary: false }
    ],
    foreignKeys: [],
    ddl: 'CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, title TEXT NOT NULL, body TEXT UNIQUE, author_id INTEGER) STRICT'
};

const base = draftOf(sqlite, structure);

function alter(draft: TableDraft, schema = 'main'): string[] {
    return alterTableSql(sqlite, schema, structure, draft);
}

function named(name: string): ColumnDraft {
    return base.columns.find((candidate) => candidate.name === name)!;
}

function replace(name: string, rest: Partial<ColumnDraft>): TableDraft {
    return {
        ...base,
        columns: base.columns.map((candidate) => (candidate.name === name ? { ...candidate, ...rest } : candidate))
    };
}

describe('createTableSql for SQLite', () => {
    test('declares AUTOINCREMENT on the key column and the options after the table', () => {
        expect(createTableSql(sqlite, 'main', base)).toEqual([
            [
                'CREATE TABLE "notes" (',
                '    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,',
                '    "title" TEXT NOT NULL,',
                '    "body" TEXT,',
                '    "author_id" INTEGER,',
                '    UNIQUE ("body")',
                ') STRICT'
            ].join('\n'),
            'CREATE INDEX "idx_title" ON "notes" ("title")'
        ]);
    });

    test('writes a composite key, a foreign key and an index in an attached schema', () => {
        const draft: TableDraft = {
            ...emptyDraft(),
            name: 'tag"s',
            columns: [addedColumn('a', 'INTEGER', { nullable: false }), addedColumn('b', 'INTEGER', { nullable: false, defaultValue: '0' })],
            primaryKey: ['a', 'b'],
            indexes: [{ key: 'i', originalName: null, name: 'ix', columns: ['b'], unique: true }],
            foreignKeys: [
                {
                    key: 'f',
                    originalName: null,
                    name: '',
                    columns: ['a'],
                    referencedSchema: 'aux',
                    referencedTable: 'notes',
                    referencedColumns: ['id'],
                    onUpdate: null,
                    onDelete: 'CASCADE'
                }
            ],
            options: { ...emptyDraft().options, withoutRowid: true }
        };

        expect(createTableSql(sqlite, 'aux', draft)).toEqual([
            [
                'CREATE TABLE "aux"."tag""s" (',
                '    "a" INTEGER NOT NULL,',
                '    "b" INTEGER NOT NULL DEFAULT 0,',
                '    PRIMARY KEY ("a", "b"),',
                '    FOREIGN KEY ("a") REFERENCES "notes" ("id") ON DELETE CASCADE',
                ') WITHOUT ROWID'
            ].join('\n'),
            'CREATE UNIQUE INDEX "aux"."ix" ON "tag""s" ("b")'
        ]);
    });

    test('leaves AUTOINCREMENT off a WITHOUT ROWID table, which has no rowid to count', () => {
        const [table] = createTableSql(sqlite, 'main', { ...base, options: { ...base.options, withoutRowid: true } });
        expect(table).not.toContain('AUTOINCREMENT');
        expect(table).toContain('PRIMARY KEY ("id")');
    });

    test('leaves out the type of a column that has none', () => {
        const draft = { ...emptyDraft(), name: 't', columns: [addedColumn('a', '')] };
        expect(createTableSql(sqlite, 'main', draft)[0]).toContain('"a"\n');
    });
});

describe('alterTableSql for SQLite', () => {
    test('says nothing for a draft that changes nothing, and ignores a comment', () => {
        expect(alter(base)).toEqual([]);
        expect(alter(replace('body', { comment: 'ignored' }))).toEqual([]);
    });

    test('adds a column at the end with ADD COLUMN', () => {
        expect(alter({ ...base, columns: [...base.columns, addedColumn('pinned', 'INTEGER', { nullable: false, defaultValue: '0' })] })).toEqual([
            'ALTER TABLE "notes" ADD COLUMN "pinned" INTEGER NOT NULL DEFAULT 0'
        ]);
    });

    test('renames a column and the table without a rebuild', () => {
        const draft = { ...replace('title', { name: 'heading' }), name: 'memos', indexes: [{ ...base.indexes[0]!, columns: ['heading'] }, base.indexes[1]!] };
        expect(alter(draft)).toEqual(['ALTER TABLE "notes" RENAME COLUMN "title" TO "heading"', 'ALTER TABLE "notes" RENAME TO "memos"']);
    });

    test('drops a column that no index holds, after the index that does', () => {
        const draft: TableDraft = { ...base, columns: base.columns.filter((candidate) => candidate.name !== 'author_id') };
        expect(alter(draft)).toEqual(['ALTER TABLE "notes" DROP COLUMN "author_id"']);
        expect(alter({ ...draft, columns: draft.columns.filter((candidate) => candidate.name !== 'title'), indexes: [base.indexes[1]!] })).toEqual([
            'DROP INDEX "idx_title"',
            'ALTER TABLE "notes" DROP COLUMN "title"',
            'ALTER TABLE "notes" DROP COLUMN "author_id"'
        ]);
    });

    test('creates, drops and renames an index', () => {
        const fresh = { key: 'n', originalName: null, name: 'idx_body', columns: ['body', 'title'], unique: false };
        expect(alter({ ...base, indexes: [...base.indexes, fresh] })).toEqual(['CREATE INDEX "idx_body" ON "notes" ("body", "title")']);
        expect(alter({ ...base, indexes: [base.indexes[1]!] })).toEqual(['DROP INDEX "idx_title"']);
        expect(alter({ ...base, indexes: [{ ...base.indexes[0]!, name: 'idx_heading' }, base.indexes[1]!] }, 'aux')).toEqual([
            'DROP INDEX "aux"."idx_title"',
            'CREATE INDEX "aux"."idx_heading" ON "notes" ("title")'
        ]);
    });

    test('rebuilds the table for a new type, the way SQLite documents', () => {
        expect(alter(replace('title', { type: 'VARCHAR(5)', name: 'heading' }))).toEqual([
            'PRAGMA foreign_keys=OFF',
            'BEGIN',
            [
                'CREATE TABLE "new_notes" (',
                '    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,',
                '    "title" VARCHAR(5) NOT NULL,',
                '    "body" TEXT,',
                '    "author_id" INTEGER,',
                '    UNIQUE ("body")',
                ') STRICT'
            ].join('\n'),
            'INSERT OR ABORT INTO "new_notes" ("id", "title", "body", "author_id") SELECT "id", "title", "body", "author_id" FROM "notes"',
            `DELETE FROM "sqlite_sequence" WHERE name = 'new_notes'`,
            `INSERT INTO "sqlite_sequence" (name, seq) SELECT 'new_notes', seq FROM "sqlite_sequence" WHERE name = 'notes'`,
            'DROP TABLE "notes"',
            'ALTER TABLE "new_notes" RENAME TO "notes"',
            'CREATE INDEX "idx_title" ON "notes" ("title")',
            'ALTER TABLE "notes" RENAME COLUMN "title" TO "heading"',
            'PRAGMA foreign_key_check',
            'COMMIT',
            'PRAGMA foreign_keys=ON'
        ]);
    });

    test('keeps the indexes the draft keeps and copies only the columns that survive', () => {
        const draft: TableDraft = { ...base, columns: base.columns.filter((candidate) => candidate.name !== 'body'), indexes: [base.indexes[0]!] };
        const statements = alter({ ...draft, columns: [...draft.columns, addedColumn('pinned', 'INTEGER')] });
        expect(statements).toContain('INSERT OR ABORT INTO "new_notes" ("id", "title", "author_id") SELECT "id", "title", "author_id" FROM "notes"');
        expect(statements).toContain('CREATE INDEX "idx_title" ON "notes" ("title")');
        expect(statements.join('\n')).not.toContain('UNIQUE');
    });

    test('rebuilds for a change of key, a foreign key, a move, nullability, a default and the options', () => {
        const key = {
            key: 'f',
            originalName: null,
            name: 'fk',
            columns: ['author_id'],
            referencedSchema: 'main',
            referencedTable: 'users',
            referencedColumns: ['id'],
            onUpdate: null,
            onDelete: null
        };

        const changes: TableDraft[] = [
            { ...base, primaryKey: [] },
            { ...base, foreignKeys: [key] },
            { ...base, columns: [named('title'), named('id'), named('body'), named('author_id')] },
            replace('body', { nullable: false }),
            replace('body', { defaultValue: "'x'" }),
            { ...base, options: { ...base.options, withoutRowid: true } }
        ];

        for (const draft of changes) {
            expect(alter(draft)[0]).toBe('PRAGMA foreign_keys=OFF');
        }
    });

    test('rebuilds for a column ADD COLUMN cannot take', () => {
        const columns = [
            addedColumn('a', 'INTEGER', { nullable: false }),
            addedColumn('b', 'TEXT', { defaultValue: 'CURRENT_TIMESTAMP' }),
            addedColumn('c', 'TEXT', { defaultValue: 'lower(1)' }),
            addedColumn('d', 'INTEGER', { autoIncrement: true })
        ];

        for (const fresh of columns) {
            expect(alter({ ...base, columns: [...base.columns, fresh] })[0]).toBe('PRAGMA foreign_keys=OFF');
        }
    });

    test('rebuilds to put a new column in the middle', () => {
        const [id, ...rest] = base.columns;
        expect(alter({ ...base, columns: [id!, addedColumn('x', 'TEXT'), ...rest] })[0]).toBe('PRAGMA foreign_keys=OFF');
    });
});

/* What the tabs of the designer do not show: comments, collations, checks, a computed column, an expression index with a condition and a trigger. */
const PEOPLE = [
    'CREATE TABLE people (',
    "    id INTEGER PRIMARY KEY, -- the person's own number",
    '    name TEXT NOT NULL COLLATE NOCASE CHECK (length(name) > 0),',
    '    born INTEGER CONSTRAINT alive CHECK (born > 1900),',
    '    -- computed',
    '    age INTEGER GENERATED ALWAYS AS (2000 - born) STORED, /* not a "quote */',
    '    parent INTEGER REFERENCES people (id) DEFERRABLE INITIALLY DEFERRED,',
    '    CONSTRAINT past CHECK (born < 3000)',
    ') STRICT'
].join('\n');

const LIVING = 'CREATE UNIQUE INDEX living ON people (lower(name), born DESC) WHERE born > 1950';
const GREET = 'CREATE TRIGGER greet AFTER INSERT ON people BEGIN INSERT INTO greeted VALUES (new.name); END';

const people: TableStructure = {
    schema: 'main',
    name: 'people',
    kind: 'table',
    columns: [
        columnInfo('id', 'INTEGER', { nullable: false, autoIncrement: true }),
        columnInfo('name', 'TEXT', { nullable: false }),
        columnInfo('born', 'INTEGER'),
        columnInfo('age', 'INTEGER', { generated: true }),
        columnInfo('parent', 'INTEGER')
    ],
    primaryKey: ['id'],
    rowKey: ['id'],
    indexes: [{ name: 'living', columns: ['born'], unique: true, primary: false, sql: LIVING }],
    foreignKeys: [
        {
            name: null,
            columns: ['parent'],
            referencedSchema: 'main',
            referencedTable: 'people',
            referencedColumns: ['id'],
            onUpdate: null,
            onDelete: null
        }
    ],
    triggers: [{ name: 'greet', timing: 'AFTER', event: 'INSERT', sql: GREET }],
    ddl: PEOPLE
};

const everyone = draftOf(sqlite, people);

function peopleWith(changes: Readonly<Record<string, Partial<ColumnDraft>>>, rest: Partial<TableDraft> = {}): TableDraft {
    const names = (list: readonly string[]): string[] => list.map((name) => changes[name]?.name ?? name);

    return {
        ...everyone,
        columns: everyone.columns.map((candidate) => ({ ...candidate, ...changes[candidate.name] })),
        primaryKey: names(everyone.primaryKey),
        indexes: everyone.indexes.map((index) => ({ ...index, columns: names(index.columns) })),
        foreignKeys: everyone.foreignKeys.map((key) => ({ ...key, columns: names(key.columns), referencedColumns: names(key.referencedColumns) })),
        ...rest
    };
}

/* The people, a table that references them and one the trigger fills, after the statements for `draft` ran. */
function applied(draft: TableDraft): Database {
    const db = new Database(':memory:', { strict: true });

    const setup = [
        // The SQLite of macOS turns this on, unlike the one in the helper.
        'PRAGMA legacy_alter_table=OFF',
        PEOPLE,
        LIVING,
        'CREATE TABLE greeted (name TEXT)',
        GREET,
        'CREATE TABLE pets (owner INTEGER REFERENCES people (id))',
        "INSERT INTO people (name, born) VALUES ('Ada', 1815 + 100), ('Linus', 1969)",
        'INSERT INTO pets VALUES (2)'
    ];

    for (const statement of [...setup, ...alterTableSql(sqlite, 'main', people, draft)]) {
        db.run(statement);
    }

    return db;
}

function sqlIn(db: Database, name: string): string {
    return db.query<{ sql: string }, [string]>('SELECT sql FROM sqlite_schema WHERE name = ?').get(name)!.sql;
}

describe('a table SQLite rebuilt', () => {
    test('keeps its triggers, checks, collations, computed columns and the expressions and conditions of its indexes', () => {
        const db = applied(peopleWith({ born: { type: 'ANY' } }));
        expect(sqlIn(db, 'greet')).toBe(GREET);
        expect(sqlIn(db, 'living')).toBe('CREATE UNIQUE INDEX "living" ON people (lower(name), born DESC) WHERE born > 1950');
        expect(sqlIn(db, 'people')).toBe(
            [
                'CREATE TABLE "people" (',
                '    "id" INTEGER NOT NULL,',
                '    "name" TEXT COLLATE NOCASE NOT NULL CHECK (length(name) > 0),',
                '    "born" ANY CONSTRAINT alive CHECK (born > 1900),',
                '    "age" INTEGER GENERATED ALWAYS AS (2000 - born) STORED,',
                '    "parent" INTEGER,',
                '    PRIMARY KEY ("id"),',
                '    FOREIGN KEY ("parent") REFERENCES "people" ("id") DEFERRABLE INITIALLY DEFERRED,',
                '    CONSTRAINT past CHECK (born < 3000)',
                ') STRICT'
            ].join('\n')
        );
        expect(db.query('SELECT id, name, age FROM people ORDER BY id').values()).toEqual([
            [1, 'Ada', 85],
            [2, 'Linus', 31]
        ]);
    });

    test('carries new names of the table and its columns into everything that names them', () => {
        const db = applied(peopleWith({ id: { name: 'number' }, name: { name: 'id' }, born: { name: 'year', type: 'ANY' } }, { name: 'persons' }));
        db.run('PRAGMA foreign_keys=ON');
        db.run("INSERT INTO persons (id, year) VALUES ('Grace', 1960)");
        db.run('INSERT INTO pets VALUES (3)');
        expect(db.query('SELECT name FROM greeted').values()).toEqual([['Ada'], ['Linus'], ['Grace']]);
        expect(sqlIn(db, 'pets')).toContain('REFERENCES "persons" ("number")');
        expect(sqlIn(db, 'living')).toContain('(lower("id"), "year" DESC) WHERE "year" > 1950');
        expect(db.query('SELECT age FROM persons WHERE number = 3').values()).toEqual([[40]]);
        expect(() => db.run('INSERT INTO pets VALUES (9)')).toThrow('FOREIGN KEY');
        expect(() => db.run("INSERT INTO persons (id) VALUES ('')")).toThrow('CHECK');
    });

    test('gives a new column the name a kept one had', () => {
        const draft = peopleWith({ born: { name: 'year' } });
        const db = applied({ ...draft, columns: [addedColumn('born', 'TEXT'), ...draft.columns] });
        expect(db.query('SELECT born, year FROM people ORDER BY id').values()).toEqual([
            [null, 1915],
            [null, 1969]
        ]);
    });
});

test('a rebuild keeps what the keys of a table say beyond their columns', () => {
    const ddl = [
        'CREATE TABLE members (',
        '    team TEXT,',
        '    email TEXT,',
        '    code TEXT UNIQUE ON CONFLICT IGNORE,',
        '    note TEXT,',
        '    PRIMARY KEY (team COLLATE NOCASE, code DESC),',
        '    CONSTRAINT one UNIQUE (email),',
        '    UNIQUE ("email" COLLATE NOCASE) ON CONFLICT REPLACE',
        ')'
    ].join('\n');
    const members: TableStructure = {
        ...structure,
        name: 'members',
        columns: ['team', 'email', 'code', 'note'].map((name) => columnInfo(name, 'TEXT')),
        primaryKey: ['team', 'code'],
        rowKey: ['team', 'code'],
        indexes: [
            { name: 'sqlite_autoindex_members_1', columns: ['code'], unique: true, primary: false },
            { name: 'sqlite_autoindex_members_2', columns: ['team', 'code'], unique: true, primary: true },
            { name: 'sqlite_autoindex_members_3', columns: ['email'], unique: true, primary: false },
            { name: 'sqlite_autoindex_members_4', columns: ['email'], unique: true, primary: false }
        ],
        ddl
    };
    const original = draftOf(sqlite, members);
    const draft: TableDraft = {
        ...original,
        columns: original.columns.map((column) =>
            column.name === 'note' ? { ...column, type: 'BLOB' } : column.name === 'email' ? { ...column, name: 'mail' } : column
        ),
        indexes: original.indexes.map((index) => ({ ...index, columns: index.columns.map((name) => (name === 'email' ? 'mail' : name)) }))
    };
    const db = new Database(':memory:', { strict: true });

    for (const statement of [ddl, ...alterTableSql(sqlite, 'main', members, draft)]) {
        db.run(statement);
    }

    expect(sqlIn(db, 'members')).toContain('PRIMARY KEY ("team" COLLATE NOCASE, "code" DESC)');
    expect(sqlIn(db, 'members')).toContain('UNIQUE ("code") ON CONFLICT IGNORE');
    db.run("INSERT INTO members VALUES ('a', 'ada@x', 'one', NULL), ('a', 'ADA@X', 'two', NULL), ('b', 'bob@x', 'two', NULL)");
    expect(db.query('SELECT team, mail, code FROM members').values()).toEqual([['a', 'ADA@X', 'two']]);
    expect(() => db.run("INSERT INTO members VALUES ('A', 'eve@x', 'two', NULL)")).not.toThrow();
    expect(db.query('SELECT count(*) FROM members').values()).toEqual([[1]]);
});

test('a rebuild keeps a check and a key whose name goes beyond ASCII', () => {
    const ddl =
        'CREATE TABLE cafes (stars INTEGER CONSTRAINT étoiles CHECK (stars > 0), city TEXT, CONSTRAINT café CHECK (stars < 6), CONSTRAINT clé UNIQUE (city COLLATE NOCASE))';
    const original = draftOf(sqlite, {
        ...structure,
        name: 'cafes',
        columns: [columnInfo('stars', 'INTEGER'), columnInfo('city', 'TEXT')],
        primaryKey: [],
        rowKey: null,
        indexes: [{ name: 'sqlite_autoindex_cafes_1', columns: ['city'], unique: true, primary: false }],
        ddl
    });

    expect(original.columns[0]!.carried.checks).toBe('CONSTRAINT étoiles CHECK (stars > 0)');
    expect(original.checks).toEqual(['CONSTRAINT café CHECK (stars < 6)']);
    expect(original.indexes[0]!.clauses?.terms.get('city')).toBe('COLLATE NOCASE');
});

describe('when SQLite checks a foreign key', () => {
    const reference = (referencedTable: string, referencedColumns = ['id']): TableStructure['foreignKeys'][number] => ({
        name: null,
        columns: ['id'],
        referencedSchema: 'main',
        referencedTable,
        referencedColumns,
        onUpdate: null,
        onDelete: null
    });

    const timingsOf = (ddl: string, foreignKeys: TableStructure['foreignKeys']): (string | undefined)[] =>
        draftOf(sqlite, { ...people, indexes: [], triggers: [], foreignKeys, ddl }).foreignKeys.map((foreignKey) => foreignKey.timing);

    test('stays with its own key when one column has several', () => {
        // SQLite lists the last key of a table first.
        const keys = [reference('b'), reference('a')];
        const deferred = 'DEFERRABLE INITIALLY DEFERRED';
        expect(timingsOf(`CREATE TABLE t (id INTEGER REFERENCES a (id) ${deferred} REFERENCES "b" (id))`, keys)).toEqual([undefined, deferred]);
        expect(timingsOf(`CREATE TABLE t (id INTEGER, FOREIGN KEY (id) REFERENCES a (id), FOREIGN KEY ("ID") REFERENCES B (id) ${deferred})`, keys)).toEqual([
            deferred,
            undefined
        ]);
    });

    test('stays with a key that names no columns beside one that names others of the same table', () => {
        const ddl = 'CREATE TABLE t (id INTEGER REFERENCES a DEFERRABLE INITIALLY DEFERRED REFERENCES a (alt))';
        expect(timingsOf(ddl, [reference('a', ['alt']), reference('a')])).toEqual([undefined, 'DEFERRABLE INITIALLY DEFERRED']);
    });

    test('is found for a key that names no referenced columns', () => {
        expect(timingsOf('CREATE TABLE t (id INTEGER REFERENCES [a] DEFERRABLE)', [reference('a', ['key'])])).toEqual(['DEFERRABLE']);
    });
});

describe('renaming columns in SQLite', () => {
    test('passes names on and swaps them in an order the server takes', () => {
        const chained = applied(peopleWith({ name: { name: 'born' }, born: { name: 'year' } }));
        expect(chained.query('SELECT born, year FROM people WHERE id = 2').values()).toEqual([['Linus', 1969]]);

        const swapped = applied(peopleWith({ name: { name: 'born' }, born: { name: 'name' } }));
        expect(swapped.query('SELECT born, name FROM people WHERE id = 2').values()).toEqual([['Linus', 1969]]);
        expect(alterTableSql(sqlite, 'main', people, peopleWith({ name: { name: 'born' }, born: { name: 'name' } }))).toEqual([
            'ALTER TABLE "people" RENAME COLUMN "name" TO "new_born"',
            'ALTER TABLE "people" RENAME COLUMN "born" TO "name"',
            'ALTER TABLE "people" RENAME COLUMN "new_born" TO "born"'
        ]);
    });

    test('renames an index without losing its expression or condition', () => {
        const draft = peopleWith({ born: { name: 'year' } });
        const db = applied({ ...draft, indexes: draft.indexes.map((index) => ({ ...index, name: 'alive' })) });
        expect(sqlIn(db, 'alive')).toContain('(lower(name), "year" DESC) WHERE "year" > 1950');
    });

    test('keeps the condition of an index whose columns change', () => {
        const [statement] = alterTableSql(sqlite, 'main', people, { ...everyone, indexes: [{ ...everyone.indexes[0]!, columns: ['name'] }] }).slice(1);
        expect(statement).toBe('CREATE UNIQUE INDEX "living" ON "people" ("name") WHERE born > 1950');
    });

    test('carries the new name of a column into the condition of an index whose columns change', () => {
        const draft = peopleWith({ name: { name: 'born' }, born: { name: 'name' } });
        const db = applied({ ...draft, indexes: draft.indexes.map((index) => ({ ...index, columns: ['born'] })) });
        expect(sqlIn(db, 'living')).toBe('CREATE UNIQUE INDEX "living" ON "people" ("born") WHERE "name" > 1950');
    });
});
