import type { ChatApprovalItem, ChatQuestionItem, ChatSubagentResult } from '@adecore/agent-contracts';
import type { Tolerant } from '@adecore/agent-contracts/tolerance';
import { messageOf } from '@adecore/ui';
import i18next from 'i18next';
import type { ChatThreadItem } from '../chat-sink';
import { isWaiting } from '../state/chats';
import { errorCode, isConnectionError, type ChatTransport } from '../transport';

// What the panel opens on: the newest end of the conversation, which is where an agent that works is.
const SUBAGENT_PAGE = 60;

export interface SubagentConversationState {
    status: 'loading' | 'ready' | 'failed';
    items: ChatThreadItem[];
    pending: Array<ChatApprovalItem | ChatQuestionItem>;
    source: ChatSubagentResult['source'] | null;
    context: NonNullable<ChatSubagentResult['context']> | null;
    /* Where the page before the oldest item on screen starts; null once the start is there. */
    cursor: string | null;
    live: boolean;
    loadingEarlier: boolean;
    /* Why nothing could be read, as the machine said it. */
    error: string | null;
    /* The machine answered that it knows no such request, which is a machine from before this panel. */
    unsupported: boolean;
}

export const INITIAL_CONVERSATION: SubagentConversationState = {
    status: 'loading',
    items: [],
    pending: [],
    source: null,
    context: null,
    cursor: null,
    live: false,
    loadingEarlier: false,
    error: null,
    unsupported: false
};

/*
 * The newest page laid over what is on screen. An item that is already there is replaced where it
 * stands and a new one goes after them all. A page that shares nothing with what is held means more
 * happened than one page holds, so what is held is dropped for it rather than shown with a hole.
 */
export function mergeNewest(
    current: ChatThreadItem[],
    currentCursor: string | null,
    page: ChatThreadItem[],
    pageCursor: string | null
): { items: ChatThreadItem[]; cursor: string | null } {
    const known = new Map(current.map((item, index) => [item.id, index]));

    if (current.length > 0 && page.length > 0 && !page.some((item) => known.has(item.id))) {
        return { items: page, cursor: pageCursor };
    }

    const items = [...current];

    for (const item of page) {
        const index = known.get(item.id);

        if (index === undefined) {
            items.push(item);
        } else {
            items[index] = item;
        }
    }

    return { items, cursor: current.length === 0 ? pageCursor : currentCursor };
}

function pendingOf(items: readonly ChatThreadItem[]): Array<ChatApprovalItem | ChatQuestionItem> {
    return items.filter(isWaiting);
}

/*
 * The conversations that are open, by the link they are read over. A host counts a client that holds a
 * conversation once, however many views of it the client draws, so only the last one may let go.
 */
const holding = new WeakMap<ChatTransport, Set<SubagentConversation>>();

/*
 * One subagent's conversation as a panel follows it. Opening asks for the newest page and holds the
 * conversation on the machine, which then says whenever it grew; each time, the newest page is asked
 * again and laid over what is there. A socket that comes back holds it again, and letting go is the
 * last thing it says.
 */
export class SubagentConversation {
    private readonly transport: ChatTransport;
    private readonly chatId: string;
    private readonly toolUseId: string;
    private readonly onChange: (state: SubagentConversationState) => void;
    private readonly unsubscribe: Array<() => void> = [];
    private state: SubagentConversationState = INITIAL_CONVERSATION;
    private disposed = false;
    // One request at a time, so a refresh never lands under an older page that arrived after it.
    private queue: Promise<void> = Promise.resolve();
    private refreshWaiting = false;
    private earlier: Promise<void> | null = null;

    constructor(transport: ChatTransport, chatId: string, toolUseId: string, onChange: (state: SubagentConversationState) => void) {
        this.transport = transport;
        this.chatId = chatId;
        this.toolUseId = toolUseId;
        this.onChange = onChange;
    }

    get current(): SubagentConversationState {
        return this.state;
    }

    start(): Promise<void> {
        const open = holding.get(this.transport) ?? new Set();
        holding.set(this.transport, open.add(this));

        this.unsubscribe.push(
            () => open.delete(this),
            this.transport.on('chat.subagentChanged', (event) => {
                if (event.chatId === this.chatId && event.toolUseId === this.toolUseId) {
                    void this.refresh();
                }
            }),
            this.transport.subscribeStatus((status) => {
                if (status === 'open') {
                    void this.enqueue(() => this.readNewest(true));
                }
            })
        );

        return this.enqueue(() => this.readNewest(true));
    }

    /* The newest page again; calls that arrive while one waits become that one. */
    refresh(): Promise<void> {
        if (this.refreshWaiting) {
            return this.queue;
        }

        this.refreshWaiting = true;

        return this.enqueue(() => {
            this.refreshWaiting = false;

            return this.readNewest(false);
        });
    }

    loadEarlier(): Promise<void> {
        // A page on its way answers every call made meanwhile; a scroll asks for one on every frame.
        this.earlier ??= this.enqueue(async () => {
            const cursor = this.state.cursor;

            if (cursor === null) {
                return;
            }

            this.set({ loadingEarlier: true });

            try {
                const page = await this.ask({ cursor, limit: SUBAGENT_PAGE });
                const items = [...page.items, ...this.state.items];
                this.set({ items, pending: pendingOf(page.pending ?? items), cursor: page.history.cursor, live: page.live, loadingEarlier: false });
            } catch (error) {
                if (errorCode(error) === 'history-expired') {
                    // The record was written again under this panel; what it holds now is the only truth.
                    this.set({ items: [], cursor: null, loadingEarlier: false });
                    await this.readNewest(false);

                    return;
                }

                this.set({ loadingEarlier: false, error: messageOf(error, i18next.t('agent-chat:subagents.noAnswer')) });
            }
        }).finally(() => {
            this.earlier = null;
        });

        return this.earlier;
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;

        for (const off of this.unsubscribe.splice(0)) {
            off();
        }

        const heldElsewhere = [...(holding.get(this.transport) ?? [])].some((other) => other.chatId === this.chatId && other.toolUseId === this.toolUseId);

        if (this.transport.status === 'open' && !heldElsewhere) {
            void this.transport.request('chat.subagent', { chatId: this.chatId, toolUseId: this.toolUseId, limit: 1, watch: false }).catch(() => undefined);
        }
    }

    private async readNewest(watch: boolean): Promise<void> {
        try {
            const page = await this.ask({ limit: SUBAGENT_PAGE, ...(watch ? { watch: true } : {}) });
            // A task that went to another agent continues in that agent's chat, which may start as a copy of this one.
            const handedOver = this.state.context?.chatId !== page.context?.chatId;
            const merged = mergeNewest(handedOver ? [] : this.state.items, this.state.cursor, page.items, page.history.cursor);

            this.set({
                status: 'ready',
                items: merged.items,
                // A request this version cannot read is never answered from here; its row in the thread says where to.
                pending: pendingOf(page.pending ?? merged.items),
                cursor: merged.cursor,
                live: page.live,
                source: page.source,
                context: page.context ?? null,
                error: null
            });
        } catch (error) {
            if (this.state.status === 'ready' && isConnectionError(error)) {
                // What is on screen stays; the socket that comes back asks again.
                return;
            }

            const unsupported = errorCode(error) === 'unknown-request';
            this.set({ status: 'failed', error: messageOf(error, i18next.t('agent-chat:subagents.noAnswer')), unsupported });
        }
    }

    private ask(extra: { cursor?: string; limit: number; watch?: boolean }): Promise<Tolerant<ChatSubagentResult>> {
        return this.transport.request('chat.subagent', { chatId: this.chatId, toolUseId: this.toolUseId, ...extra });
    }

    private enqueue(work: () => Promise<void>): Promise<void> {
        const next = this.queue.then(() => (this.disposed ? undefined : work()));
        this.queue = next.catch(() => undefined);

        return next;
    }

    private set(patch: Partial<SubagentConversationState>): void {
        if (this.disposed) {
            return;
        }

        this.state = { ...this.state, ...patch };
        this.onChange(this.state);
    }
}
