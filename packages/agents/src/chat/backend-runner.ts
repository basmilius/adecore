import type { BackendHost, BackendLaunch, ChatBackend } from '../backends/backend.ts';
import type { ChatProvider } from '../providers/provider.ts';

/* What a running backend asks of its host, so what a host that takes one up has to answer again. */
export type BackendCalls = Pick<BackendLaunch, 'owesWake' | 'saveGeneratedImage'>;

/* A backend an earlier process of the host left running for a chat. */
export interface CarriedBackend {
    /* What the chat gave to `ChatBackend.handOver`. */
    readonly state: unknown;
    /* Takes it up. What it said in the meantime reaches `host` first, and never before this returned. */
    adopt(calls: BackendCalls, host: BackendHost): ChatBackend;
    /* Ends it, for a chat that cannot take it up. */
    drop(): void;
}

/*
 * Where the backends of a host run when that is not the host's own process, so a CLI and the turn it
 * is in go on while the host is replaced.
 */
export interface BackendRunner {
    create(chat: { chatId: string; provider: ChatProvider }, launch: BackendLaunch, host: BackendHost): ChatBackend;
    /* Asked as the host goes down: whether another one comes that takes the chats up. */
    handsOver(): boolean;
    /* The chats an earlier process left a backend for that nobody took up yet. */
    carriedChats(): readonly string[];
    /* The backend left for this chat, handed out once; null for none. */
    carried(chatId: string): CarriedBackend | null;
}
