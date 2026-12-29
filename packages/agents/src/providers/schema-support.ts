import type { ChatProvider } from './provider.ts';

/*
 * Whether a model of a provider answers in a JSON Schema. `unsupported-model` and `unsupported-provider` say which of the
 * two takes none. `unknown` is an agent that says it only once it runs: a message with a schema is accepted, and its turn
 * fails when the agent then turns out to take none.
 */
export type OutputSchemaSupport = 'supported' | 'unsupported-model' | 'unsupported-provider' | 'unknown';

/* For a host that wants to know before it sends. `started` says that the agent had its chance to tell, so it is unknown no more. */
export function outputSchemaSupport(
    provider: Pick<ChatProvider, 'capabilities' | 'catalog' | 'structuredOutputByModel' | 'structuredOutputKnown'>,
    model: string,
    started = false
): OutputSchemaSupport {
    const answers = provider.catalog.answersInSchema(model);
    const unknown = !started && provider.structuredOutputKnown?.() === false;

    if (answers === false) {
        return 'unsupported-model';
    }

    if (unknown) {
        return 'unknown';
    }

    if (answers === undefined && provider.structuredOutputByModel === true) {
        return 'unsupported-model';
    }

    return provider.capabilities.structuredOutput === undefined ? 'unsupported-provider' : 'supported';
}
