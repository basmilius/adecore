import { describe, expect, test } from 'bun:test';
import { composerKeyHandler, pickInMenu } from './key-handler';
import type { ComposerMenus } from './use-composer-menus';

function menus(patch: Partial<Record<keyof ComposerMenus, unknown>> = {}): { menus: ComposerMenus; picked: string[] } {
    const picked: string[] = [];

    const fake = {
        activeIndex: 0,
        moveInMenu: () => false,
        commandMenuOpen: false,
        commands: [{ name: 'compact' }],
        completeCommand: () => picked.push('command'),
        skillMenuOpen: false,
        skillMatches: [{ name: 'review' }],
        chooseSkill: () => picked.push('skill'),
        mentionMenuOpen: false,
        mentionCount: 1,
        chooseMentionAt: () => picked.push('mention'),
        referenceMenuOpen: false,
        referenceMatches: [{}],
        chooseReferenceAt: () => picked.push('reference'),
        ...patch
    };

    return { menus: fake as unknown as ComposerMenus, picked };
}

function key(name: string, patch: Partial<KeyboardEvent> = {}): KeyboardEvent {
    return { key: name, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...patch } as KeyboardEvent;
}

const OPEN_MENUS = [
    ['command', 'commandMenuOpen'],
    ['skill', 'skillMenuOpen'],
    ['mention', 'mentionMenuOpen'],
    ['reference', 'referenceMenuOpen']
] as const;

describe('pickInMenu', () => {
    test.each(OPEN_MENUS)('Tab picks from the open %s menu', (kind, flag) => {
        const { menus: open, picked } = menus({ [flag]: true });

        expect(pickInMenu(key('Tab'), open)).toBe(true);
        expect(picked).toEqual([kind]);
    });

    test.each(OPEN_MENUS.flatMap(([kind, flag]) => (['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const).map((modifier) => [kind, flag, modifier] as const)))(
        'Tab or Enter with a modifier picks nothing from the open %s menu (%s, %s)',
        (_kind, flag, modifier) => {
            const { menus: open, picked } = menus({ [flag]: true });

            expect(pickInMenu(key('Tab', { [modifier]: true }), open)).toBe(false);
            expect(pickInMenu(key('Enter', { [modifier]: true }), open)).toBe(false);
            expect(picked).toEqual([]);
        }
    );

    test.each(OPEN_MENUS.slice(1))('Enter picks from the open %s menu', (kind, flag) => {
        const { menus: open, picked } = menus({ [flag]: true });

        expect(pickInMenu(key('Enter'), open)).toBe(true);
        expect(picked).toEqual([kind]);
    });
});

describe('composerKeyHandler', () => {
    function handler(open: ComposerMenus, sent: string[]) {
        return composerKeyHandler({
            chatId: 'chat',
            host: { isApplePlatform: () => false, isAppShortcut: () => false, openNewChat: null },
            sendKey: 'enter',
            text: '',
            menus: open,
            history: { leave: () => false, recalled: () => false, recall: () => false } as never,
            noteKey: () => {},
            suggestion: null,
            toggleStash: () => {},
            submit: (how) => sent.push(how),
            cancelEdit: () => false,
            cancelImport: () => false,
            holdPoints: () => false,
            pointsHeld: false
        });
    }

    test.each([
        ['an IME keyCode', { keyCode: 229 }],
        ['the key Process', { key: 'Process' }],
        ['a composition', { isComposing: true }]
    ])('leaves %s to the input method, even when a menu is open', (_name, patch) => {
        const { menus: open, picked } = menus({ skillMenuOpen: true });
        const sent: string[] = [];
        const event = key('Enter', { stopPropagation: () => {}, ...patch });

        expect(handler(open, sent)(event, {} as never)).toBe(false);
        expect(picked).toEqual([]);
        expect(sent).toEqual([]);
    });
});
