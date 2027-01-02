import type { ChatUserItem } from '@adecore/agent-contracts';
import type { Referable, Referables } from '../host/references';
import { presentReferences, type ReferenceToken } from './mentions';

/* A `#` of a person in a thread, with the time of its message. */
export interface ThreadReference {
    id: string;
    at: number;
}

/* What a person had pointed at by `at`, the latest last, so a message sent since changes no older reply. */
export function referencedBy(references: readonly ThreadReference[], at: number): ThreadReference[] {
    return references.filter((reference) => reference.at <= at);
}

/*
 * How each id is spelled in a text: under the name it was picked with where `spelled` knows it, else
 * under the name it has now. An id with neither has no token.
 */
export function referenceTokens(ids: readonly string[], items: readonly Referable[], spelled: Readonly<Record<string, string>> = {}): ReferenceToken[] {
    return [...new Set(ids)].flatMap((id) => {
        const name = spelled[id] ?? items.find((item) => item.id === id)?.name;

        return name === undefined || name === '' ? [] : [{ id, name }];
    });
}

/*
 * How a sent message spells what it points at: under the name each had when it was sent, where the
 * item kept it and the text still holds it, else under the name it has now.
 */
export function messageReferenceTokens(
    item: Pick<ChatUserItem, 'text' | 'chats' | 'references' | 'referenceNames'>,
    items: readonly Referable[]
): ReferenceToken[] {
    const ids = [...(item.chats ?? []), ...(item.references ?? [])];
    const sent = referenceTokens(ids, [], item.referenceNames);
    const placed = presentReferences(item.text, ids, sent);

    return [
        ...sent.filter((token) => placed.includes(token.id)),
        ...referenceTokens(
            ids.filter((id) => !placed.includes(id)),
            items
        )
    ];
}

/* What a reference stands under in the menu, outermost first: a canvas, a design, or a design on a canvas. */
function parentsOf(item: Referable): string[] {
    return (item.trail ?? []).filter((step) => step.kind === 'canvas' || step.kind === 'design').map((step) => step.id);
}

/* How many rows of `shown` an item stands under. A parent the menu does not list, such as the design of the chat that asks, indents nothing. */
export function referenceDepth(item: Referable, shown: readonly Referable[]): number {
    return parentsOf(item).filter((id) => shown.some((row) => row.id === id)).length;
}

const GROUPS: readonly Referable['group'][] = ['canvas', 'views', 'output'];

/* Whether an item is on offer for a query at all, before its name is held against it. */
function isOffered({ chatsOnly }: Referables, item: Referable, query: string): boolean {
    return (!chatsOnly || item.kind === 'chat') && (query !== '' || item.searchOnly !== true);
}

/* Whether a `#query` has anything to choose from. Without it a bare `#` would open a menu that says nothing matches. */
export function opensReferences(referables: Referables, query: string): boolean {
    return referables.items.some((item) => isOffered(referables, item, query));
}

/* What a `#query` offers, a project at a time as the menu draws it, in each the canvas first and the output last: never an id in `exclude`, and only chats where the machine takes no more. */
export function referenceSuggestions(referables: Referables, query: string, exclude: readonly string[], limit: number): Referable[] {
    const needle = query.toLowerCase();

    // A name on the way counts as well, so typing a project or a canvas finds what stands in it.
    const found = new Set(
        referables.items.filter(
            (item) =>
                item.name !== '' &&
                isOffered(referables, item, query) &&
                !exclude.includes(item.id) &&
                [item.name, ...(item.trail ?? []).map((step) => step.name)].some((name) => name.toLowerCase().includes(needle))
        )
    );

    // A node or a chat of a design never stands in the menu without its parent above it, even one that does not match or is picked.
    const parents = new Set(referables.chatsOnly ? [] : [...found].flatMap(parentsOf));
    const matches = referables.items.filter((item) => found.has(item) || parents.has(item.id));

    const sections = [...new Set(matches.map((item) => item.section?.id))];

    const ordered = sections.flatMap((section) => GROUPS.flatMap((group) => matches.filter((item) => item.section?.id === section && item.group === group)));

    // An item's own name goes before a name on the way, or everything on a canvas named like one of its nodes could push that node out.
    const named = ordered.filter((item) => item.name.toLowerCase().includes(needle));
    const matchIds = new Set(matches.map((item) => item.id));
    // Per section, or a large first project would keep every other one out of the menu.
    const kept = new Map<string, ReadonlySet<string>>();

    for (const item of [...named, ...ordered]) {
        if (!found.has(item)) {
            continue;
        }

        const section = item.section?.id ?? '';
        const rows = new Set([...(kept.get(section) ?? []), ...parentsOf(item).filter((id) => matchIds.has(id)), item.id]);

        if (rows.size <= limit) {
            kept.set(section, rows);
        }
    }

    return ordered.filter((item) => kept.get(item.section?.id ?? '')?.has(item.id) === true);
}
