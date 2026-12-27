import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider } from '../../../host/host';
import type { Referable } from '../../../host/references';
import { ComposerMenu } from './ComposerMenu';
import type { ComposerMenus } from './use-composer-menus';

const BOARD = { id: 'board', name: 'Board', kind: 'canvas' } as const;
const SITE = { id: 'site', name: 'Site', kind: 'design' } as const;

function markupOf(referenceMatches: Referable[]): string {
    const menus = { listId: 'menu', menuIndex: 0, activeIndex: 0, referenceMenuOpen: true, referenceMatches } as unknown as ComposerMenus;

    return renderToStaticMarkup(
        <ChatHostProvider host={{}}>
            <ComposerMenu menus={menus} />
        </ChatHostProvider>
    );
}

/* Each row of the `#` menu with the class that indents it, or null for a row at the edge. */
function rowsOf(referenceMatches: Referable[]): [string, string | null][] {
    return [...markupOf(referenceMatches).matchAll(/role="option".*?class="([^"]*)".*?<span[^>]*>([^<]*)<\/span>/g)].map(([, className, name]) => [
        name!,
        /\bpl-\d+/.exec(className!)?.[0] ?? null
    ]);
}

test('a chat of a design is indented under it, one step further where the design stands on a canvas', () => {
    expect(
        rowsOf([
            { ...BOARD, group: 'views' },
            { ...SITE, group: 'views', trail: [BOARD] },
            { id: 'header', name: 'Header', kind: 'chat', group: 'views', trail: [BOARD, SITE] }
        ])
    ).toEqual([
        ['Board', null],
        ['Site', 'pl-6'],
        ['Header', 'pl-10']
    ]);
});

test('what the agents made stands under a heading of its own, with a mark of its own', () => {
    const markup = markupOf([
        { ...BOARD, group: 'views' },
        { id: 'report', name: 'Report', kind: 'artifact', group: 'output' }
    ]);

    expect(markup.match(/role="group"/g)).toHaveLength(2);
    expect(markup).toContain('id="menu-output"');
    expect(markup.match(/<svg/g)).toHaveLength(2);
});

test('a chat whose design is not in the menu stands at the edge', () => {
    expect(rowsOf([{ id: 'header', name: 'Header', kind: 'chat', group: 'views', trail: [SITE] }])).toEqual([['Header', null]]);
});
