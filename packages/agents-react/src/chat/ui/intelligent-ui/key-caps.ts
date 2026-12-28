import { shortcut, shortcutParts } from '@adecore/ui';

/* How an agent may write a key, by its lower case, as the word a shortcut is parsed from. */
const KEY_WORDS: Readonly<Record<string, string>> = {
    mod: 'Mod',
    ctrl: 'Ctrl',
    control: 'Ctrl',
    alt: 'Alt',
    option: 'Alt',
    opt: 'Alt',
    shift: 'Shift',
    meta: 'Meta',
    cmd: 'Meta',
    command: 'Meta',
    enter: 'Enter',
    return: 'Enter',
    escape: 'Escape',
    esc: 'Escape',
    backspace: 'Backspace',
    delete: 'Delete',
    del: 'Delete',
    tab: 'Tab',
    space: 'Space',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    up: 'ArrowUp',
    down: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown'
};

function keyWord(word: string): string | undefined {
    const name = word.toLowerCase();

    return Object.hasOwn(KEY_WORDS, name) ? KEY_WORDS[name] : undefined;
}

/*
 * The caps of a shortcut written as `mod+K`, the way this platform prints them. Of keys that form no
 * shortcut, such as two letters or one with a key it has no name for, the unnamed ones stand as written.
 */
export function uiKeyCaps(text: string, apple: boolean): string[] {
    const written = text.trim();
    // A trailing `++` is the plus key itself, which a plain split would read as two empty words.
    const words = (written.endsWith('++') ? [...written.slice(0, -2).split('+'), '+'] : written === '+' ? ['+'] : written.split('+'))
        .map((word) => word.trim())
        .filter((word) => word !== '')
        .map((word) => keyWord(word) ?? (/^f\d{1,2}$/i.test(word) ? word.toUpperCase() : word));

    try {
        return shortcutParts(shortcut(words.join('+')), apple);
    } catch {
        return words.flatMap((word) => (keyWord(word) === undefined ? word : shortcutParts(shortcut(word), apple)));
    }
}
