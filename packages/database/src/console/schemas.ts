import type { SchemaInfo } from '../protocol/index.ts';

/* The schemas a person works in first, the ones the server keeps for itself last. */
export function orderSchemas(schemas: readonly SchemaInfo[]): SchemaInfo[] {
    return [...schemas.filter((schema) => !schema.system), ...schemas.filter((schema) => schema.system)];
}
