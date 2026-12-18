import { createContext, useContext, useState, useSyncExternalStore, type RefObject } from 'react';
import type { ChatThreadItem } from '../../chat-sink';
import { useChatHost, type HostSkill } from '../../host/host';
import { useHostReferables, useHostSkills } from '../../host/host-hooks';
import type { Referable, ReferenceStep } from '../../host/references';
import { ChatScopeContext, useChatScope } from '../../scope';
import { useChats } from '../../state/chats';
import type { ThreadReference } from '../chat-references';
import type { ReferenceLookup } from './reference-lookup';

const referencedOf = new WeakMap<Record<string, ChatThreadItem>, string>();

function NOOP_SUBSCRIBE() {
    return () => {};
}

function EMPTY_KEY(): string {
    return '';
}

export interface ProvidedReferenceLookup {
    readonly scopeId: string;
    readonly chatId: string;
    readonly lookup: ReferenceLookup;
    readonly current: RefObject<ReferenceLookup>;
}

/*
 * Lifted once per thread, so the rows of a timeline share one lookup and one read of the thread's `#` references.
 * A row still reads the host's referables and skills itself, which is what draws it again on a rename.
 */
export const ThreadReferenceContext = createContext<ProvidedReferenceLookup | null>(null);

/*
 * What a person pointed at with `#` in a thread, oldest first, as a time and an id per line. A string, so the selector that reads
 * it answers the same value until a message with another one comes; the structure a streamed word
 * leaves alone is what it is cached on.
 */
function threadReferencedKey(structure: Record<string, ChatThreadItem> | undefined): string {
    if (structure === undefined) {
        return '';
    }

    const cached = referencedOf.get(structure);

    if (cached !== undefined) {
        return cached;
    }

    const references: ThreadReference[] = [];

    for (const item of Object.values(structure)) {
        if (item.kind === 'user') {
            for (const id of [...(item.chats ?? []), ...(item.references ?? [])]) {
                references.push({ id, at: item.createdAt });
            }
        }
    }

    // An earlier page is added behind the messages already here, so the order of the items says nothing.
    const key = references
        .sort((a, b) => a.at - b.at)
        .map(({ id, at }) => `${at} ${id}`)
        .join('\n');

    referencedOf.set(structure, key);

    return key;
}

function referencesOf(key: string): ThreadReference[] {
    if (key === '') {
        return [];
    }

    return key.split('\n').map((line) => {
        const space = line.indexOf(' ');

        return { at: Number(line.slice(0, space)), id: line.slice(space + 1) };
    });
}

function sameSteps(left: readonly ReferenceStep[] | undefined, right: readonly ReferenceStep[] | undefined): boolean {
    if (left === right) {
        return true;
    }

    if (left === undefined || right === undefined || left.length !== right.length) {
        return false;
    }

    for (let i = 0; i < left.length; i++) {
        const before = left[i]!;
        const after = right[i]!;

        if (before !== after && (before.id !== after.id || before.name !== after.name || before.kind !== after.kind)) {
            return false;
        }
    }

    return true;
}

function sameReferables(left: readonly Referable[], right: readonly Referable[]): boolean {
    if (left === right) {
        return true;
    }

    if (left.length !== right.length) {
        return false;
    }

    for (let i = 0; i < left.length; i++) {
        const before = left[i]!;
        const after = right[i]!;

        if (before === after) {
            continue;
        }

        if (
            before.id !== after.id ||
            before.name !== after.name ||
            before.kind !== after.kind ||
            before.detail !== after.detail ||
            before.group !== after.group ||
            before.read !== after.read ||
            before.section?.id !== after.section?.id ||
            before.section?.name !== after.section?.name ||
            before.section?.current !== after.section?.current ||
            !sameSteps(before.trail, after.trail)
        ) {
            return false;
        }
    }

    return true;
}

function sameSkills(left: readonly HostSkill[] | undefined, right: readonly HostSkill[] | undefined): boolean {
    if (left === right) {
        return true;
    }

    if (left === undefined || right === undefined || left.length !== right.length) {
        return false;
    }

    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
            return false;
        }
    }

    return true;
}

function buildLookup(
    scopeId: string,
    items: ReferenceLookup['items'],
    openReference: ((scopeId: string, id: string) => void) | null | undefined,
    outsideReference: ((scopeId: string, id: string) => ReturnType<NonNullable<ReferenceLookup['outside']>>) | undefined,
    key: string,
    skills: ReferenceLookup['skills']
): ReferenceLookup {
    return {
        items,
        open: openReference ? (id: string) => openReference(scopeId, id) : null,
        ...(outsideReference ? { outside: (id: string) => outsideReference(scopeId, id) } : {}),
        referenced: referencesOf(key),
        skills
    };
}

interface LookupSnapshot {
    scopeId: string;
    items: ReferenceLookup['items'];
    openReference: ((scopeId: string, id: string) => void) | null | undefined;
    outsideReference: ((scopeId: string, id: string) => ReturnType<NonNullable<ReferenceLookup['outside']>>) | undefined;
    key: string;
    skills: ReferenceLookup['skills'];
    lookup: ReferenceLookup;
}

/* Preserves the same `ReferenceLookup` object across renders while its inputs are unchanged. */
function createLookupKeeper(): (
    scopeId: string,
    items: ReferenceLookup['items'],
    openReference: ((scopeId: string, id: string) => void) | null | undefined,
    outsideReference: ((scopeId: string, id: string) => ReturnType<NonNullable<ReferenceLookup['outside']>>) | undefined,
    key: string,
    skills: ReferenceLookup['skills']
) => ReferenceLookup {
    let previous: LookupSnapshot | null = null;

    return (scopeId, items, openReference, outsideReference, key, skills) => {
        if (
            previous !== null &&
            previous.scopeId === scopeId &&
            previous.openReference === openReference &&
            previous.outsideReference === outsideReference &&
            previous.key === key &&
            sameReferables(previous.items, items) &&
            sameSkills(previous.skills, skills)
        ) {
            return previous.lookup;
        }

        const lookup = buildLookup(scopeId, items, openReference, outsideReference, key, skills);
        previous = { scopeId, items, openReference, outsideReference, key, skills, lookup };

        return lookup;
    };
}

/* Computes a thread's lookup directly from host and chat stores, for the provider at the top of a timeline. */
export function useThreadReferenceLookup(scopeId: string, chatId: string): ReferenceLookup {
    const { openReference, outsideReference } = useChatHost();
    const scope = useContext(ChatScopeContext);
    const referables = useHostReferables(scopeId, chatId);
    const skills = useHostSkills(scopeId, chatId);
    const [keepLookup] = useState(createLookupKeeper);

    const readKey = (): string => (scope === null ? '' : threadReferencedKey(useChats.getState().byKey[scope.keyOf(chatId)]?.structure));
    const key = useSyncExternalStore(scope === null ? NOOP_SUBSCRIBE : useChats.subscribe, readKey, readKey);

    return keepLookup(scopeId, referables.items, openReference, outsideReference, key, skills);
}

/* Ref to the lifted lookup when rendered inside a timeline, or null outside one. */
export function useProvidedReferenceLookupRef(scopeId: string, chatId: string): RefObject<ReferenceLookup> | null {
    const provided = useContext(ThreadReferenceContext);

    return provided !== null && provided.scopeId === scopeId && provided.chatId === chatId ? provided.current : null;
}

/* What the views, nodes and chats of a thread stand for now, and how one opens, for the rows that draw chips. */
export function useReferenceLookup(chatId: string): ReferenceLookup {
    return useReferenceLookupIn(useChatScope().id, chatId);
}

/* The same for a row that may stand outside a scope. */
export function useReferenceLookupIn(scopeId: string, chatId: string): ReferenceLookup {
    const provided = useContext(ThreadReferenceContext);
    const hit = provided !== null && provided.scopeId === scopeId && provided.chatId === chatId;
    const { openReference, outsideReference } = useChatHost();
    const scope = useContext(ChatScopeContext);
    const referables = useHostReferables(scopeId, chatId);
    const skills = useHostSkills(scopeId, chatId);

    const readKey = (): string => (hit || scope === null ? '' : threadReferencedKey(useChats.getState().byKey[scope.keyOf(chatId)]?.structure));
    const key = useSyncExternalStore(hit || scope === null ? NOOP_SUBSCRIBE : useChats.subscribe, hit ? EMPTY_KEY : readKey, hit ? EMPTY_KEY : readKey);

    if (hit) {
        return provided.lookup;
    }

    return buildLookup(scopeId, referables.items, openReference, outsideReference, key, skills);
}
