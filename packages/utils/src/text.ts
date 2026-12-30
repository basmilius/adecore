/* The first half of a surrogate pair, a UTF-16 code unit that cannot stand alone. */
export function isHighSurrogate(code: number): boolean {
    return code >= 0xd800 && code <= 0xdbff;
}

export function isLowSurrogate(code: number): boolean {
    return code >= 0xdc00 && code <= 0xdfff;
}

/* `text` as a pattern that matches it literally, with or without the `u` flag. Not for inside a character class, where a `-` still makes a range. */
export function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
