import { randomUUID } from 'node:crypto';
import {
    activeSubagents,
    activeWorkflows,
    outlineItems,
    type AgentStatus,
    type ChatApprovalItem,
    type ChatEvent,
    type ChatHistoryResult,
    type ChatInfo,
    type ChatItem,
    type ChatQuestionItem,
    type ChatSubagentItem,
    type ChatToolItem
} from '@adecore/agent-contracts';
import { appendToolOutput } from '@adecore/agent-contracts/text';
import { ChatError } from '../chat-error.ts';
import { isBackgroundWork } from './background-work.ts';
import { requestSummaries } from './request-summary.ts';

/*
 * The state of one chat as the client sees it. Every mutation answers the event that describes
 * it, so the host broadcasts exactly what it applied and a reload can rebuild from `snapshot`.
 */
export class ChatThread {
    info: ChatInfo;
    private readonly items = new Map<string, ChatItem>();
    private readonly order: string[] = [];
    private historyGeneration = randomUUID();
    private readonly indices = new Map<string, number>();
    private readonly requests = new Map<string, ChatApprovalItem | ChatQuestionItem>();
    // What the host asks a person beside the CLI's own requests, such as a card a verb waits on.
    private readonly holds = new Set<string>();

    constructor(info: ChatInfo, items: ChatItem[] = []) {
        this.info = info;

        for (const item of items) {
            this.items.set(item.id, item);
            this.indices.set(item.id, this.order.length);
            this.order.push(item.id);
            this.indexRequest(item);
        }

        this.syncRequests();
    }

    get(id: string): ChatItem | undefined {
        return this.items.get(id);
    }

    list(): ChatItem[] {
        return this.order.map((id) => this.items.get(id)!);
    }

    find<K extends ChatItem['kind']>(kind: K, match: (item: Extract<ChatItem, { kind: K }>) => boolean): Extract<ChatItem, { kind: K }> | undefined {
        for (let i = this.order.length - 1; i >= 0; i--) {
            const item = this.items.get(this.order[i]);

            if (item?.kind === kind && match(item as Extract<ChatItem, { kind: K }>)) {
                return item as Extract<ChatItem, { kind: K }>;
            }
        }

        return undefined;
    }

    upsert(item: ChatItem): ChatEvent {
        if (!this.items.has(item.id)) {
            this.indices.set(item.id, this.order.length);
            this.order.push(item.id);
        }

        this.items.set(item.id, item);
        const wasPending = this.requests.has(item.id);
        this.indexRequest(item);

        if (wasPending || item.kind === 'approval' || item.kind === 'question') {
            this.syncRequests();
        }

        return { type: 'item', item, historyIndex: this.indices.get(item.id)! };
    }

    /*
     * Puts what the record keeps of each item in its place, now that the record is on disk. An item that changed
     * while it was written stays, and so does one whose output is still added to or read as the result of a task.
     * No event tells of it, since the thread says the same.
     */
    keepStored(written: readonly ChatItem[], stored: readonly ChatItem[]): void {
        for (const [i, item] of written.entries()) {
            const kept = stored[i]!;
            const settled = item.kind === 'turn' || (item.kind === 'tool' && item.state !== 'running' && !isBackgroundWork(item));

            if (kept !== item && settled && this.items.get(item.id) === item) {
                this.items.set(item.id, kept);
            }
        }
    }

    /* Streams text into an assistant or thinking item, or partial output into a tool call that is still running. */
    appendText(itemId: string, text: string): ChatEvent | null {
        const item = this.items.get(itemId);

        if (item?.kind === 'assistant' || item?.kind === 'thinking') {
            this.items.set(itemId, { ...item, text: item.text + text });

            return { type: 'delta', itemId, text };
        }

        if (item?.kind === 'tool' && item.state === 'running') {
            const progress = item.progress ?? { startedAt: null, description: null, output: null };
            this.items.set(itemId, { ...item, progress: { ...progress, output: appendToolOutput(progress.output, text) } });

            return { type: 'delta', itemId, text };
        }

        return null;
    }

    /* While the host holds the chat for a person, a turn that runs reads as waiting on them. */
    patchInfo(patch: Partial<ChatInfo>): ChatEvent {
        const held = patch.status === 'running' && this.holds.size > 0 ? { ...patch, status: 'needs-you' as const } : patch;
        // Thinking belongs to the turn it happens in, whichever way that turn ended.
        const ended = 'activeTurnId' in patch && this.info.thinking !== undefined ? { thinking: undefined } : {};
        // The one place every turn opens through, whoever opened it.
        const opened = typeof patch.activeTurnId === 'string' && this.info.failure !== undefined ? { failure: undefined } : {};
        this.info = { ...this.info, ...ended, ...opened, ...held };

        return { type: 'info', info: this.info };
    }

    /* How far the model got with the thinking under way; undefined once it stopped. */
    setThinking(thinking: ChatInfo['thinking']): ChatEvent {
        this.info = { ...this.info, thinking };

        return { type: 'info', info: this.info, transient: true };
    }

    get held(): boolean {
        return this.holds.size > 0;
    }

    /* False when the key held the chat already. */
    hold(key: string): boolean {
        if (this.holds.has(key)) {
            return false;
        }

        this.holds.add(key);

        return true;
    }

    /* False when the key did not hold the chat. */
    release(key: string): boolean {
        return this.holds.delete(key);
    }

    /* Empties the thread; the info carries on with the patch on top. */
    reset(patch: Partial<ChatInfo>): ChatEvent {
        this.items.clear();
        this.indices.clear();
        this.requests.clear();
        this.historyGeneration = randomUUID();
        this.order.length = 0;
        this.info = { ...this.info, ...patch };
        this.syncRequests();

        return { type: 'reset', info: this.info, items: [] };
    }

    /* Applies an event this thread answered before, as a log read back after a restart hands it in. */
    apply(event: ChatEvent): void {
        switch (event.type) {
            case 'item':
                this.upsert(event.item);

                break;
            case 'delta':
                this.appendText(event.itemId, event.text);

                if (event.uiQueries) {
                    const item = this.items.get(event.itemId);

                    if (item?.kind === 'assistant') {
                        this.items.set(item.id, { ...item, uiQueries: event.uiQueries });
                    }
                }

                break;
            case 'info':
                this.info = event.info;

                break;
            case 'reset':
                // The info whole and no patch on the old one, since a log drops the fields the reset set to undefined.
                this.info = event.info;
                this.reset({});

                for (const item of event.items) {
                    this.upsert(item);
                }

                break;
        }
    }

    setStatus(status: AgentStatus): ChatEvent {
        return this.patchInfo({ status });
    }

    /* A request can outlive the turn it came in, when work the CLI runs beside its turns asked it. */
    statusFor(activeTurnId: string | null): AgentStatus {
        if (this.requests.size > 0 || this.holds.size > 0) {
            return 'needs-you';
        }

        return activeTurnId === null ? 'idle' : 'running';
    }

    pending(): Array<ChatApprovalItem | ChatQuestionItem> {
        return [...this.requests.values()].sort((left, right) => this.indices.get(left.id)! - this.indices.get(right.id)!);
    }

    private indexRequest(item: ChatItem): void {
        if ((item.kind === 'approval' && item.decision === 'pending') || (item.kind === 'question' && item.state === 'pending')) {
            this.requests.set(item.id, item);
        } else {
            this.requests.delete(item.id);
        }
    }

    /*
     * `info.requests` follows the request items, so whatever event comes next carries what the chat waits on,
     * and a log read back rebuilds it the same way.
     */
    private syncRequests(): void {
        const { requests: _requests, ...rest } = this.info;
        const pending = this.pending();
        this.info = pending.length === 0 ? rest : { ...rest, requests: requestSummaries(pending) };
    }

    history(limit = 90, cursor?: string): ChatHistoryResult {
        let end = this.order.length;

        if (cursor) {
            const [generation, offset] = cursor.split(':');
            end = Number(offset);

            if (generation !== this.historyGeneration || !/^\d+$/.test(offset ?? '') || !Number.isSafeInteger(end) || end < 0 || end > this.order.length) {
                throw new ChatError('history-expired', 'The conversation changed. Reload its history.');
            }
        }

        const items: ChatItem[] = [];
        let bytes = 0;
        let start = end;

        while (start > 0 && items.length < Math.min(100, Math.max(1, limit))) {
            const item = this.items.get(this.order[start - 1])!;
            const size = Buffer.byteLength(JSON.stringify(item));

            // An atomic item is never cut; an oversized item travels alone.
            if (items.length && bytes + size > 512 * 1024) {
                break;
            }

            items.unshift(item);
            bytes += size;
            start--;
        }

        return { items, history: { start, cursor: start ? `${this.historyGeneration}:${start}` : null } };
    }

    /* The active sub-agents a page that begins at `start` leaves out. */
    subagentsBefore(start: number): ChatSubagentItem[] {
        return activeSubagents(this.list()).filter((item) => this.indices.get(item.id)! < start);
    }

    /* The active Workflow calls a page that begins at `start` leaves out. */
    workflowsBefore(start: number): ChatToolItem[] {
        return activeWorkflows(this.list()).filter((item) => this.indices.get(item.id)! < start);
    }

    /* The outline of what a page that begins at `start` leaves out, with the replies in `marked` that a bookmark is on. */
    outlineBefore(start: number, marked?: ReadonlySet<string>): ChatItem[] {
        return outlineItems(
            this.order.slice(0, start).map((id) => this.items.get(id)!),
            marked
        );
    }

    snapshot(): { info: ChatInfo; items: ChatItem[] } {
        return { info: this.info, items: this.list() };
    }
}

/* Sets the status again by the open turn and what the thread waits on, after either changed. */
export function refreshStatus(thread: ChatThread): ChatEvent {
    return thread.setStatus(thread.statusFor(thread.info.activeTurnId));
}
