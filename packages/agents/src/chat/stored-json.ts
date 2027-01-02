/*
 * Reads what a host has on disk of a chat. A message used to name one `quoteSource` for the blockquote at the
 * head of its text; it is read as the one entry of `quotes` it stands for, and written as that from then on.
 */
export function parseStoredJson(raw: string): unknown {
    return raw.includes('"quoteSource"') ? JSON.parse(raw, (_, value: unknown) => upgradedMessage(value)) : JSON.parse(raw);
}

function upgradedMessage(value: unknown): unknown {
    if (typeof value !== 'object' || value === null || !('quoteSource' in value) || !('text' in value) || typeof value.text !== 'string') {
        return value;
    }

    const { quoteSource, ...message } = value;
    const itemId = (quoteSource as { itemId?: unknown } | null)?.itemId;
    const block = /^(?:>(?: [^\n]*)?(?:\n|$))+/.exec(value.text)?.[0].trimEnd();

    if (typeof itemId !== 'string' || block === undefined) {
        return message;
    }

    const rest = value.text.slice(block.length);
    const from = block.length + (rest.length - rest.trimStart().length);
    const answer = rest.trim() === '' ? {} : { answer: { from, to: value.text.trimEnd().length } };

    return { ...message, quotes: [{ from: 0, to: block.length, ...answer, source: { kind: 'reply', itemId } }] };
}
