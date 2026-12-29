import type { ChatOutputSchema } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { type BackendAnswer, clipped } from '../output-schema.ts';
import { INVALID_PARAMS } from './json-rpc-transport.ts';
import { atLeast } from './version.ts';

/*
 * How a prompt asks an ACP agent for an answer in a JSON Schema, and where the end of the turn has it. Every name an agent
 * gives these fields is in this file, since none of them is part of a released version of the protocol.
 */

/* What the end of a turn says of its schema: an answer, or that the agent could not use the schema itself. */
export type AcpSchemaEnd = BackendAnswer | { refused: string };

/* An agent may write a field it has nothing for as `null`, which no schema of a turn takes: each has an object at its root. */
function answered(value: unknown): boolean {
    return value !== undefined && value !== null;
}

export interface AcpSchemaRoute {
    // What goes on a `session/prompt` beside the prompt.
    fields(schema: ChatOutputSchema): Record<string, unknown>;
    // What the end of the turn has for it: the prompt's response, or the idle of version 2. Null when it has nothing.
    read(end: unknown): AcpSchemaEnd | null;
}

/*
 * The proposal in agentclientprotocol/agent-client-protocol#3114. No agent is known to follow it yet, and its names may
 * still change. Both versions of the protocol carry the same two fields; only the capability has another place.
 */
export const RESPONSE_FORMAT: AcpSchemaRoute = {
    fields: (schema) => ({ responseFormat: { type: 'jsonSchema', schema } }),
    read: (end) => (isRecord(end) && answered(end.output) ? { value: end.output } : null)
};

/* The part of the proposal an agent announces it with, out of the prompt capabilities of either version. */
export function announcedFormats(prompt: unknown): { responseFormat?: unknown } {
    return isRecord(prompt) && isRecord(prompt.responseFormat) ? { responseFormat: prompt.responseFormat } : {};
}

export function announcesSchemas(prompt: unknown): boolean {
    const formats = announcedFormats(prompt).responseFormat;

    return isRecord(formats) && isRecord(formats.jsonSchema);
}

/* The field of version 2's idle that holds the answer, for the end of a turn made out of it. */
export function idleOutput(update: Record<string, unknown>): { output?: unknown } {
    return answered(update.output) ? { output: update.output } : {};
}

/* A way of the agent's own, which it does not announce, so the version it names has to tell. */
export interface AcpOwnSchemas {
    route: AcpSchemaRoute;
    // The oldest version known to have it. An older agent ignores the field without a word.
    since: string;
}

// How Grok names a schema its validator cannot compile, in the place where it says why an answer broke one.
const GROK_BAD_SCHEMA = /^invalid output schema\b/i;

/* Grok's `_meta` (xai-org/grok-build). It does not announce it, and 1.0.45 is the oldest source that was read. */
export const GROK_SCHEMAS: AcpOwnSchemas = {
    route: {
        fields: (schema) => ({ _meta: { outputSchema: schema } }),
        read: (end) => {
            const meta = isRecord(end) && isRecord(end._meta) ? end._meta : {};
            const error = meta.structuredOutputError;

            if (typeof error === 'string') {
                // The session bounds the errors of an answer, but not what a turn failed on, and this text can quote the schema.
                return GROK_BAD_SCHEMA.test(error) ? { refused: clipped(error) } : { errors: [error] };
            }

            return answered(meta.structuredOutput) ? { value: meta.structuredOutput } : null;
        }
    },
    since: '1.0.45'
};

/*
 * How an agent takes a schema with a prompt over this version of the protocol: as the protocol has it when it says so, else
 * in a way of its own. An agent that does not know a field ignores it, so `own` counts only for a version that certainly
 * has it.
 */
export function schemaRoute(
    spoken: 1 | 2,
    { outputSchemas, version }: { outputSchemas: boolean; version: string | null },
    own: AcpOwnSchemas | undefined
): AcpSchemaRoute | null {
    if (outputSchemas) {
        return RESPONSE_FORMAT;
    }

    return own !== undefined && spoken === 1 && version !== null && atLeast(version, own.since) ? own.route : null;
}

/* Whether an error on a prompt with a schema is about that schema. Any other prompt it does not take gets the same code, so its text decides. */
export function refusesSchema(code: number | null, text: string): boolean {
    return code === INVALID_PARAMS && /schema|response.?format/i.test(text);
}
