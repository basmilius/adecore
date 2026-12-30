import { isRecord } from '@adecore/utils/record';

/*
 * How a call of an MCP tool ended by the envelope around its answer, which an agent may report as completed either
 * way: an MCP result with `isError`, or Grok's `{"type":"MCP",...,"output":{"OkayOutput":"..."}}`, where the name of
 * the variant says it. `unknown` is a variant of Grok's that names neither. An answer without such an envelope is `ok`.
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

    const variants = Object.keys(answer.output);

    if (variants.some((variant) => variant.includes('Error'))) {
        return 'failed';
    }

    return variants.includes('OkayOutput') ? 'ok' : 'unknown';
}
