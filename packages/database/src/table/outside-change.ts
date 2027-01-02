import type { ChangeAuthor } from '../client/types.ts';

/* What changed on the server while the table on screen kept showing what it had. */
export interface OutsideChange {
    /* The shape stays news until a person reloads; changed rows are on screen with any page that loads after them. */
    readonly kind: 'schema' | 'rows';
    /* Left out when nobody was named, or when more than one was. */
    readonly by?: ChangeAuthor;
    /* The change did not say which table, so it may be another one. */
    readonly wide: boolean;
    readonly count: number;
    readonly since: number;
}

export interface AnnouncedChange {
    readonly table?: string;
    readonly by?: ChangeAuthor;
}

function isSameAuthor(left: ChangeAuthor | undefined, right: ChangeAuthor | undefined): boolean {
    if (left === undefined || right === undefined) {
        return false;
    }

    return left.id === right.id && (left.id !== undefined || left.name === right.name);
}

/* Changes that follow each other stay one message, counted from the first. */
export function addOutsideChange(before: OutsideChange | null, kind: OutsideChange['kind'], change: AnnouncedChange, now: number): OutsideChange {
    const wide = change.table === undefined;

    if (before === null) {
        return { kind, wide, count: 1, since: now, ...(change.by === undefined ? {} : { by: change.by }) };
    }

    return {
        kind: before.kind === 'schema' ? 'schema' : kind,
        wide: before.wide && wide,
        count: before.count + 1,
        since: before.since,
        ...(isSameAuthor(before.by, change.by) ? { by: change.by } : {})
    };
}
