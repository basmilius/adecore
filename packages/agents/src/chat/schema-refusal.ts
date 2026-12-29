import { isRecord } from '@adecore/utils/record';

// An error is a few sentences; a longer body is not read to its end.
const MAX_ERROR_BYTES = 64 * 1024;

// The status already says that the request failed, so a body that is slow to come is not worth a longer wait.
const ERROR_BODY_TIMEOUT_MS = 5_000;

// Codes, in lower case, that say a request was wrong without saying what in it, so the message may still name the schema.
const UNSPECIFIC_CODES: ReadonlySet<string> = new Set([
    'bad_request',
    'badrequest',
    'invalid_parameter_value',
    'invalid_request',
    'invalid_request_error',
    'invalid_value',
    'unsupported_parameter',
    'unsupported_value'
]);

/* The body as text, or null for one that is too long, that did not end in time or that a stop cut off. */
async function shortText(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<string | null> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    let gaveUp = false;

    // Ends a read that still waits as well.
    const giveUp = (): void => {
        gaveUp = true;
        reader.cancel().catch(() => undefined);
    };

    const timer = setTimeout(giveUp, ERROR_BODY_TIMEOUT_MS);
    signal.addEventListener('abort', giveUp, { once: true });

    try {
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
            bytes += part.value.byteLength;

            if (bytes > MAX_ERROR_BYTES) {
                giveUp();

                break;
            }

            text += decoder.decode(part.value, { stream: true });
        }
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
    }

    return gaveUp ? null : text + decoder.decode();
}

function isFormat(name: unknown): boolean {
    return typeof name === 'string' && name.startsWith('response_format');
}

/* Whether a code names a cause. One of digits only repeats the status, as a number does. */
function namesCause(code: unknown): boolean {
    return typeof code === 'string' && !/^\d*$/.test(code) && !UNSPECIFIC_CODES.has(code.toLowerCase());
}

function namesSchema(body: unknown): boolean {
    if (!isRecord(body)) {
        return false;
    }

    const { code, param, message } = isRecord(body.error) ? body.error : body;

    if (code === 'invalid_json_schema') {
        return true;
    }

    // What an API points at is the cause, whatever its message quotes.
    if (typeof param === 'string' && param !== '') {
        return isFormat(param);
    }

    if (Array.isArray(body.detail)) {
        return body.detail.some((entry) => isRecord(entry) && Array.isArray(entry.loc) && entry.loc.some(isFormat));
    }

    if (namesCause(code)) {
        return false;
    }

    return [message, body.error].some((text) => typeof text === 'string' && (text.includes('response_format') || text.includes('json_schema')));
}

/*
 * Whether a `/chat/completions` API turned down the `response_format` of a request rather than something else in it.
 * The body may quote the request and with it the key, so this answers only yes or no, and no error of reading it gets out.
 * A body that cannot be read to its end within a few seconds, or before `signal` stops the turn, is a no.
 */
export async function refusesSchema(response: Response, signal: AbortSignal): Promise<boolean> {
    if ((response.status !== 400 && response.status !== 422) || response.body === null || signal.aborted) {
        return false;
    }

    try {
        const text = await shortText(response.body, signal);

        return text !== null && namesSchema(JSON.parse(text));
    } catch {
        return false;
    }
}
