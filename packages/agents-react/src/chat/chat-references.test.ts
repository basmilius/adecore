import { describe, expect, test } from 'bun:test';
import { referablesOfChats, type Referable, type Referables } from '../host/references';
import { opensReferences, referenceDepth, referenceSuggestions, referenceTokens } from './chat-references';

const ITEMS: Referable[] = [
    { id: 'view-research', name: 'Research Q3', kind: 'chat', group: 'views' },
    { id: 'view-sketch', name: 'Sketch', kind: 'drawing', group: 'views' },
    { id: 'node-research', name: 'Research', kind: 'note', group: 'canvas' },
    { id: 'node-flow', name: 'Onboarding flow', kind: 'diagram', group: 'canvas' }
];

describe('referenceSuggestions', () => {
    const referables: Referables = { items: ITEMS, chatsOnly: false };

    test('matches the query anywhere in the name, whatever its case, with what stands on this canvas first', () => {
        expect(referenceSuggestions(referables, 'RESEARCH', [], 8).map((item) => item.id)).toEqual(['node-research', 'view-research']);
        expect(referenceSuggestions(referables, 'flow', [], 8).map((item) => item.id)).toEqual(['node-flow']);
    });

    test('leaves out what the chat already picked and stops at the limit', () => {
        expect(referenceSuggestions(referables, 'research', ['node-research'], 8).map((item) => item.id)).toEqual(['view-research']);
        expect(referenceSuggestions(referables, '', [], 1).map((item) => item.id)).toEqual(['node-research']);
    });

    test('offers only chats to a machine that takes no more', () => {
        expect(referenceSuggestions({ items: ITEMS, chatsOnly: true }, '', [], 8).map((item) => item.id)).toEqual(['view-research']);
    });
});

describe('referenceSuggestions over output', () => {
    const report: Referable = { id: 'report', name: 'Research report', kind: 'artifact', group: 'output' };

    test('finds what the agents made by its name, after the canvas and the views', () => {
        const referables = { items: [report, ...ITEMS], chatsOnly: false };
        expect(referenceSuggestions(referables, 'research', [], 8).map((item) => item.id)).toEqual(['node-research', 'view-research', 'report']);
    });

    test('is not offered to a machine that takes only chats', () => {
        expect(referenceSuggestions({ items: [report], chatsOnly: true }, '', [], 8)).toEqual([]);
    });
});

describe('referenceSuggestions over projects', () => {
    test('stops at the limit per project, so a large project keeps no other out of the menu', () => {
        const current = { id: 'project-a', name: 'A', current: true };
        const other = { id: 'project-b', name: 'B' };

        const items: Referable[] = [
            { id: 'a1', name: 'One', kind: 'chat', group: 'views', section: current },
            { id: 'a2', name: 'Two', kind: 'chat', group: 'views', section: current },
            { id: 'b1', name: 'Three', kind: 'chat', group: 'views', section: other }
        ];

        expect(referenceSuggestions({ items, chatsOnly: false }, '', [], 1).map((item) => item.id)).toEqual(['a1', 'b1']);
    });
});

describe('referenceSuggestions over the output of projects', () => {
    test('keeps each project together, with its output last', () => {
        const current = { id: 'project-a', name: 'A', current: true };
        const other = { id: 'project-b', name: 'B' };

        const items: Referable[] = [
            { id: 'a-output', name: 'Report', kind: 'artifact', group: 'output', section: current },
            { id: 'a-view', name: 'Planner', kind: 'chat', group: 'views', section: current },
            { id: 'b-output', name: 'Audit', kind: 'artifact', group: 'output', section: other },
            { id: 'b-view', name: 'Runner', kind: 'chat', group: 'views', section: other }
        ];

        expect(referenceSuggestions({ items, chatsOnly: false }, '', [], 8).map((item) => item.id)).toEqual(['a-view', 'a-output', 'b-view', 'b-output']);
    });
});

describe('referenceSuggestions over a canvas', () => {
    const items: Referable[] = [
        { id: 'board', name: 'Board', kind: 'canvas', group: 'views' },
        { id: 'runner', name: 'Runner', kind: 'terminal', group: 'views', trail: [{ id: 'board', name: 'Board', kind: 'canvas' }] }
    ];

    test('a node comes with its canvas above it, also one that does not match or is picked', () => {
        expect(referenceSuggestions({ items, chatsOnly: false }, 'run', [], 8).map((item) => item.id)).toEqual(['board', 'runner']);
        expect(referenceSuggestions({ items, chatsOnly: false }, 'run', ['board'], 8).map((item) => item.id)).toEqual(['board', 'runner']);
    });

    test('typing the name of a canvas finds what stands on it', () => {
        expect(referenceSuggestions({ items, chatsOnly: false }, 'boa', [], 8).map((item) => item.id)).toEqual(['board', 'runner']);
    });
});

describe('referenceSuggestions over a canvas with more nodes than fit', () => {
    const api = { id: 'api', name: 'API', kind: 'canvas' } as const;
    const nodeOn = (id: string, name: string): Referable => ({ id, name, kind: 'note', group: 'views', trail: [api] });
    const nodes = Array.from({ length: 30 }, (_, i) => nodeOn(`note-${i}`, `Note ${i}`));
    const items: Referable[] = [{ ...api, group: 'views' }, ...nodes, nodeOn('namesake', 'API')];
    const ids = (from: readonly Referable[], query: string, limit: number): string[] =>
        referenceSuggestions({ items: from, chatsOnly: false }, query, [], limit).map((item) => item.id);

    test('a node named like its canvas keeps a place, in the order of the list', () => {
        expect(ids(items, 'api', 4)).toEqual(['api', 'note-0', 'note-1', 'namesake']);
    });

    test('a canvas that comes along counts toward the limit, and a node that does not fit with it is left out', () => {
        const first: Referable = { id: 'first', name: 'Note first', kind: 'note', group: 'canvas' };

        expect(ids([first, ...items], 'note', 3)).toEqual(['first', 'api', 'note-0']);
        expect(ids([first, ...items], 'note', 2)).toEqual(['first']);
    });
});

describe('references that wait for a search', () => {
    const board = { id: 'board', name: 'Board', kind: 'canvas' } as const;
    const runner: Referable = { id: 'runner', name: 'Runner', kind: 'chat', group: 'views', trail: [board], searchOnly: true };
    const items: Referable[] = [runner, { ...board, group: 'views' }, { id: 'plan', name: 'Plan', kind: 'note', group: 'views' }];

    test('take no row and no place until a person types', () => {
        expect(referenceSuggestions({ items, chatsOnly: false }, '', [], 2).map((item) => item.id)).toEqual(['board', 'plan']);
        expect(referenceSuggestions({ items, chatsOnly: false }, 'run', [], 2).map((item) => item.id)).toEqual(['runner', 'board']);
    });

    test('open no menu on a bare # when nothing else is on offer', () => {
        expect(opensReferences({ items, chatsOnly: false }, '')).toBe(true);
        expect(opensReferences({ items, chatsOnly: true }, '')).toBe(false);
        expect(opensReferences({ items, chatsOnly: true }, 'r')).toBe(true);
    });
});

describe('referenceSuggestions over a design', () => {
    const board = { id: 'board', name: 'Board', kind: 'canvas' } as const;
    const site = { id: 'site', name: 'Site', kind: 'design' } as const;
    const shop = { id: 'shop', name: 'Shop', kind: 'design' } as const;

    const items: Referable[] = [
        { ...board, group: 'views' },
        { ...site, group: 'views', trail: [board] },
        { id: 'header', name: 'Header', kind: 'chat', group: 'views', trail: [board, site] },
        { id: 'planner', name: 'Planner', kind: 'chat', group: 'views' },
        { ...shop, group: 'views' },
        { id: 'cart', name: 'Cart', kind: 'chat', group: 'views', trail: [shop] }
    ];

    const rows = (query: string, exclude: string[] = [], limit = 8, from = items): [string, number][] => {
        const shown = referenceSuggestions({ items: from, chatsOnly: false }, query, exclude, limit);

        return shown.map((item) => [item.id, referenceDepth(item, shown)]);
    };

    test('a chat stands one step under its design, and two under a design on a canvas', () => {
        expect(rows('')).toEqual([
            ['board', 0],
            ['site', 1],
            ['header', 2],
            ['planner', 0],
            ['shop', 0],
            ['cart', 1]
        ]);
    });

    test('a chat that matches brings everything it stands under, also a design that is picked', () => {
        expect(rows('header')).toEqual([
            ['board', 0],
            ['site', 1],
            ['header', 2]
        ]);
        expect(rows('cart', ['shop'])).toEqual([
            ['shop', 0],
            ['cart', 1]
        ]);
    });

    test('a machine that takes only chats gets no canvas or design above them', () => {
        expect(referenceSuggestions({ items, chatsOnly: true }, 'header', [], 8).map((item) => item.id)).toEqual(['header']);
    });

    test('the limit cuts from the end, so no chat stays without its design', () => {
        expect(rows('', [], 5).map(([id]) => id)).toEqual(['board', 'site', 'header', 'planner', 'shop']);
    });

    test('a chat of a design the list leaves out stands on its own, not under the row above it', () => {
        const asking = items.filter((item) => item.id !== 'shop');

        expect(rows('shop', [], 8, asking)).toEqual([['cart', 0]]);
        expect(rows('', [], 8, asking).at(-1)).toEqual(['cart', 0]);
    });
});

describe('referablesOfChats', () => {
    test('a host without views offers its chats, and only chats', () => {
        expect(referablesOfChats([{ id: 'chat-a', title: 'Planner' }])).toEqual({
            items: [{ id: 'chat-a', name: 'Planner', kind: 'chat', group: 'views' }],
            chatsOnly: true
        });
    });
});

describe('referenceTokens', () => {
    test('spells a pick by the name it was picked under, else by the name it has now', () => {
        expect(referenceTokens(['view-sketch', 'node-flow'], ITEMS, { 'view-sketch': 'Old sketch' })).toEqual([
            { id: 'view-sketch', name: 'Old sketch' },
            { id: 'node-flow', name: 'Onboarding flow' }
        ]);
    });

    test('an id that is gone and was never spelled has no token', () => {
        expect(referenceTokens(['view-gone', 'view-gone'], ITEMS)).toEqual([]);
    });
});
