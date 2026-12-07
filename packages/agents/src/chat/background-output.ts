import type { BackgroundOutput } from '../backends/backend.ts';

// Claude Code answers the last 8 KiB of a background command, so an output read from its row is cut the same.
export const BACKGROUND_OUTPUT_BYTES = 8 * 1024;

/* The last `BACKGROUND_OUTPUT_BYTES` of a row's output, starting on a whole character. */
export function outputTail(output: string): BackgroundOutput {
    const bytes = new TextEncoder().encode(output);

    if (bytes.length <= BACKGROUND_OUTPUT_BYTES) {
        return { output, size: bytes.length, truncated: false };
    }

    let start = bytes.length - BACKGROUND_OUTPUT_BYTES;

    // A UTF-8 continuation byte is 10xxxxxx; the character it belongs to began before the cut.
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) {
        start++;
    }

    return { output: new TextDecoder().decode(bytes.subarray(start)), size: bytes.length, truncated: true };
}
