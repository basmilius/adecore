import { isRecord } from '@adecore/utils/record';

// Matched whole, since a name that only contains a word, such as `NoErrorOutput`, may say the opposite.
const GROK_FAILED = 'ErrorOutput';
const GROK_OK = 'OkayOutput';

/*
 * How a call of an MCP tool ended by the envelope around its answer, which an agent may report as completed either
 * way: an MCP result with `isError`, or Grok's `{"type":"MCP",...,"output":{"OkayOutput":"..."}}`, where the name of
 * the variant says it. `unknown` is any other variant of Grok's. An answer without such an envelope is `ok`.
 */
export function mcpOutcomeOf(answer: unknown): 'ok' | 'failed' | 'unknown' {
    if (!isRecord(answer)) {
        return 'ok';
    }

    if (answer.isError === true) {
        return 'failed';
    }

    if (answer.type !== 'MCP' || !isRecord(answer.output)) {
        return 'ok';
    }

    if (GROK_FAILED in answer.output) {
        return 'failed';
    }

    return GROK_OK in answer.output ? 'ok' : 'unknown';
}
