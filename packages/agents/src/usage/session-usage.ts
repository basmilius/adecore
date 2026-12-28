import type { UsageProvider, UsageTotals } from '@adecore/agent-contracts';
import { addInto, emptyTotals, priceReader } from './aggregate.ts';
import { costOf, type PriceBook } from './pricing.ts';
import { sessionKey, type UsageRecord } from './record.ts';

/* A session of a CLI, by the id the CLI gave it. */
export interface UsageSession {
    provider: UsageProvider;
    sessionId: string;
}

export interface SessionModelUsage {
    model: string;
    totals: UsageTotals;
    /* Null when no call of the model has a known price. */
    costUsd: number | null;
}

/* What a session spent since it began, its subagents included. */
export interface SessionUsage extends UsageSession {
    totals: UsageTotals;
    /* Null when no call has a known price, which is unknown and not free. */
    costUsd: number | null;
    /* Some calls have a known price and others do not, so `costUsd` is a lower bound. */
    partial: boolean;
    /* The most expensive first, and the ones without a price after them. */
    models: SessionModelUsage[];
}

export type SessionIndex = ReadonlyMap<string, readonly UsageRecord[]>;

/* A session and every one above it; two that name each other as parent end the walk. */
function lineOf(key: string, parents: ReadonlyMap<string, string>): ReadonlySet<string> {
    const line = new Set<string>();

    for (let at: string | undefined = key; at !== undefined && !line.has(at); at = parents.get(at)) {
        line.add(at);
    }

    return line;
}

/* The calls of every session, each under the session that made it and under every session above that one. */
export function indexBySession(records: readonly UsageRecord[], parents: ReadonlyMap<string, string>): SessionIndex {
    const index = new Map<string, UsageRecord[]>();
    const lines = new Map<string, UsageRecord[][]>();

    for (const record of records) {
        if (record.sessionId === '') {
            continue;
        }

        const key = sessionKey(record.provider, record.sessionId);
        let line = lines.get(key);

        if (line === undefined) {
            line = [...lineOf(key, parents)].map((session) => {
                const calls = index.get(session) ?? [];
                index.set(session, calls);

                return calls;
            });

            lines.set(key, line);
        }

        for (const calls of line) {
            calls.push(record);
        }
    }

    return index;
}

export function sumSessions(asked: readonly UsageSession[], index: SessionIndex, prices: PriceBook): SessionUsage[] {
    const priceOf = priceReader(prices);

    return asked.flatMap(({ provider, sessionId }) => {
        const records = index.get(sessionKey(provider, sessionId));

        if (records === undefined) {
            return [];
        }

        const totals = emptyTotals();
        const models = new Map<string, SessionModelUsage>();
        let costUsd: number | null = null;
        let unpriced = false;

        for (const record of records) {
            const model = models.get(record.model) ?? { model: record.model, totals: emptyTotals(), costUsd: null };
            const price = record.costUsd === undefined ? priceOf(record).price : null;
            const cost = record.costUsd ?? (price === null ? null : costOf(record.totals, price));
            models.set(record.model, model);
            addInto(totals, record.totals);
            addInto(model.totals, record.totals);

            if (cost === null) {
                unpriced = true;
            } else {
                costUsd = (costUsd ?? 0) + cost;
                model.costUsd = (model.costUsd ?? 0) + cost;
            }
        }

        return [
            {
                provider,
                sessionId,
                totals,
                costUsd,
                partial: unpriced && costUsd !== null,
                models: [...models.values()].sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1))
            }
        ];
    });
}
