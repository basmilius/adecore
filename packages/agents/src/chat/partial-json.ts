/* One string of a JSON object that is still being written. */
export interface PartialJsonString {
    // Decoded, without an escape or an emoji that is only half there.
    readonly text: string;
    // Whether its closing quote is in.
    readonly complete: boolean;
}

const ESCAPES: Readonly<Record<string, string>> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const HEX = /^[0-9a-f]{4}$/i;

/* The index of the first character from `at` on that is no white space. */
function skipSpace(json: string, at: number): number {
    while (at < json.length && ' \n\r\t'.includes(json.charAt(at))) {
        at += 1;
    }

    return at;
}

/* Reads the string whose opening quote is at `start`; `end` is the index after what was read. */
function readString(json: string, start: number): PartialJsonString & { readonly end: number } {
    let text = '';
    let at = start + 1;

    while (at < json.length) {
        const char = json.charAt(at);

        if (char === '"') {
            return { text, complete: true, end: at + 1 };
        }

        if (char !== '\\') {
            text += char;
            at += 1;

            continue;
        }

        const escape = json.charAt(at + 1);
        const hex = json.slice(at + 2, at + 6);

        if (escape === '' || (escape === 'u' && hex.length < 4)) {
            break;
        }

        if (escape === 'u' && HEX.test(hex)) {
            text += String.fromCharCode(Number.parseInt(hex, 16));
            at += 6;
        } else {
            text += ESCAPES[escape] ?? escape;
            at += 2;
        }
    }

    // The other half of the pair is still to come.
    return { text: text.replace(/[\ud800-\udbff]$/, ''), complete: false, end: json.length };
}

/* The index of the comma or brace after the value at `at`, whatever kind of value it is. */
function skipValue(json: string, at: number): number {
    let depth = 0;

    while (at < json.length) {
        const char = json.charAt(at);

        if (char === '"') {
            at = readString(json, at).end;

            continue;
        }

        if (depth === 0 && (char === ',' || char === '}')) {
            break;
        }

        if (char === '{' || char === '[') {
            depth += 1;
        } else if (char === '}' || char === ']') {
            depth -= 1;
        }

        at += 1;
    }

    return at;
}

/**
 * Reads top-level string fields out of the JSON text of an object that may stop anywhere, such as the input of a tool
 * call while the model writes it. A field is `null` while its value has not begun, and when it is no string. Never throws.
 */
export function readPartialJsonStrings<Name extends string>(json: string, names: readonly Name[]): Record<Name, PartialJsonString | null> {
    const fields = new Map<string, PartialJsonString | null>(names.map((name) => [name, null]));
    const start = skipSpace(json, 0);
    let at = start;

    // The brace opens the first field, a comma every next one.
    while (json.charAt(at) === (at === start ? '{' : ',')) {
        at = skipSpace(json, at + 1);

        if (json.charAt(at) !== '"') {
            break;
        }

        const key = readString(json, at);
        at = skipSpace(json, key.end);

        if (json.charAt(at) !== ':') {
            break;
        }

        at = skipSpace(json, at + 1);

        if (fields.has(key.text) && at < json.length) {
            const value = json.charAt(at) === '"' ? readString(json, at) : null;
            fields.set(key.text, value && { text: value.text, complete: value.complete });
        }

        at = skipValue(json, at);
    }

    return Object.fromEntries(fields) as Record<Name, PartialJsonString | null>;
}
