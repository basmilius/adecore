import type { ChatScope } from '../scope';
import { usageLifetime, useUsageStore } from '../state/usage';
import { whenOpen, type ChatTransport } from '../transport';

const MINUTE_MS = 60_000;

/* Reading an account's plan starts its CLI, so a host is asked this rarely, and only so often in a row. */
const READ_AGAIN_MS = 5 * MINUTE_MS;
const MAX_READS = 3;

/* A chat that asks this long after the last read gets reads of its own. */
const RENEW_MS = 60 * MINUTE_MS;

/*
 * Reads the accounts of one host that have no numbers yet, for every chat on screen that could go on
 * under one. It lives as long as the host does, so a chat that comes back shares the reads already done.
 */
class UnreadReader {
    private readonly scopeId: string;
    private readonly lifetime: AbortSignal;
    private readonly links: ChatTransport[] = [];
    private reads = 0;
    private lastAt = Number.NEGATIVE_INFINITY;
    private pending = false;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(scopeId: string, lifetime: AbortSignal) {
        this.scopeId = scopeId;
        this.lifetime = lifetime;
        lifetime.addEventListener('abort', () => clearTimeout(this.timer), { once: true });
    }

    join(link: ChatTransport): () => void {
        if (!this.pending && Date.now() - this.lastAt >= RENEW_MS) {
            this.reads = 0;
        }

        this.links.push(link);
        const offStatus = whenOpen(link, () => this.next());

        return () => {
            offStatus();
            this.links.splice(this.links.indexOf(link), 1);

            if (this.links.length === 0) {
                clearTimeout(this.timer);
            }
        };
    }

    /* Reads now or once the wait is over. A link that is down is left alone and costs no read; its next `open` comes back here. */
    private next(): void {
        clearTimeout(this.timer);
        const link = this.links.find(({ status }) => status === 'open');

        if (this.lifetime.aborted || this.pending || link === undefined || this.reads >= MAX_READS) {
            return;
        }

        const wait = this.lastAt + READ_AGAIN_MS - Date.now();

        if (wait > 0) {
            this.timer = setTimeout(() => this.next(), wait);

            return;
        }

        void this.read(link);
    }

    private async read(link: ChatTransport): Promise<void> {
        this.pending = true;
        this.reads += 1;

        try {
            const snapshot = await link.request('usage.refreshLimits', {});

            if (!this.lifetime.aborted) {
                useUsageStore.getState().setLimits(this.scopeId, snapshot);
            }
        } catch {
            // The next read is the answer to a failed one.
        }

        // Counted from the end, so the chats see the answer of a slow read before another starts.
        this.pending = false;
        this.lastAt = Date.now();
        this.next();
    }
}

/* By the lifetime of the host, so a host that was forgotten and comes back gets a reader of its own. */
const readers = new WeakMap<AbortSignal, UnreadReader>();

/* Keeps asking the host in scope for its unread accounts, within the limits above, until the returned function is called. */
export function readUnreadAccounts(scope: ChatScope): () => void {
    const lifetime = usageLifetime(scope.id);
    let reader = readers.get(lifetime);

    if (reader === undefined) {
        reader = new UnreadReader(scope.id, lifetime);
        readers.set(lifetime, reader);
    }

    return reader.join(scope.transport);
}
