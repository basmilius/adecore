/*
 * What a key types, plain and with Shift, where a Latin layout has a punctuation mark at another place than QWERTY.
 * By place and character together, since other layouts type a mark at a place that counts as a letter or as another
 * mark: Greek `;` on Q, Hebrew `/` on Q, Russian `.` on the slash key.
 */
const LAYOUT_MARKS: Readonly<Record<string, string>> = {
    // Dvorak
    KeyQ: '\'"',
    KeyW: ',<',
    KeyE: '.>',
    KeyZ: ';:',
    BracketLeft: '/?',
    Minus: '[{',
    Equal: ']}',
    // Colemak
    KeyP: ';:',
    // AZERTY
    KeyM: ',?',
    Comma: ';.'
};

/* The mark each physical key types on QWERTY with no layer on it. */
export const BASE_PUNCTUATION: Readonly<Record<string, string>> = {
    Comma: ',',
    Period: '.',
    Slash: '/',
    Semicolon: ';',
    Quote: "'",
    Backquote: '`',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '='
};

/* The mark of a key that types it at another place than QWERTY, also with Shift held, or null for any other key. */
export function layoutMark(event: { key: string; code?: string; altKey: boolean; shiftKey?: boolean }): string | null {
    const typed = event.code === undefined ? undefined : LAYOUT_MARKS[event.code];

    // QWERTZ types `;` with Shift on its comma, and Hungarian with AltGr.
    if (
        typed === undefined ||
        event.key.length !== 1 ||
        !typed.includes(event.key) ||
        (event.code === 'Comma' && event.key === ';' && (event.shiftKey || event.altKey))
    ) {
        return null;
    }

    return typed[0]!;
}
