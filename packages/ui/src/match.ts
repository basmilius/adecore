const WORD_START = /[\s\-_./:]/;

function startsWord(text: string, query: string): boolean {
    let at = text.indexOf(query);

    while (at !== -1) {
        if (at === 0 || WORD_START.test(text[at - 1]!)) {
            return true;
        }

        at = text.indexOf(query, at + 1);
    }

    return false;
}

function lettersInOrder(text: string, query: string): boolean {
    let at = 0;

    for (const letter of query.replace(/\s+/g, '')) {
        at = text.indexOf(letter, at);

        if (at === -1) {
            return false;
        }

        at += 1;
    }

    return true;
}

const ACCENTS = /[\u0300-\u036f]/g;

/* Composed again after the accents are off, since NFD takes a Hangul syllable and a voiced kana apart as well. */
function withoutAccents(text: string): string {
    return text.normalize('NFD').replace(ACCENTS, '').normalize('NFC');
}

function scoreOf(haystack: string, wanted: string): number | null {
    if (haystack.startsWith(wanted)) {
        return 5;
    }

    if (startsWord(haystack, wanted)) {
        return 4;
    }

    const words = wanted.split(/\s+/);

    if (words.every((word) => haystack.includes(word))) {
        return haystack.startsWith(words[0]!) ? 3 : 2;
    }

    return lettersInOrder(haystack, wanted) ? 1 : null;
}

/*
 * How well `text` answers to what a person typed, ignoring case: 5 when it starts with the query,
 * 4 when one of its words does, 3 when every typed word is in it and it starts with the first,
 * 2 when every typed word is in it in any order, 1 when the letters are in it in order, and `null`
 * when it does not match. A match that needs the accents left out scores half a point less, except
 * for letters in order. An empty query matches everything with 0.
 */
export function matchScore(text: string, query: string): number | null {
    // A file system may store an accent apart from its letter, which a keyboard never types.
    const wanted = query.trim().toLowerCase().normalize('NFC');

    if (wanted === '') {
        return 0;
    }

    const haystack = text.toLowerCase().normalize('NFC');
    const exact = scoreOf(haystack, wanted);
    const plain = scoreOf(withoutAccents(haystack), withoutAccents(wanted));

    if (plain === null || plain === 1) {
        return exact ?? plain;
    }

    return Math.max(exact ?? 0, plain - 0.5);
}
