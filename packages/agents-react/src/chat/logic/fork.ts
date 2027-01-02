import { clipText, type AgentKind, type ChatForkPayload, type ModelSelection, type ProviderInfo } from '@adecore/agent-contracts';
import i18next from 'i18next';
import type { ChatThreadInfo, ChatThreadItem, ChatThreadTurn } from '../../chat-sink';
import type { TimelineRow } from '../../host/timeline-row';

interface HostProviders {
    readonly providers: readonly ProviderInfo[];
    readonly loaded: boolean;
}

/* Whether a CLI keeps a conversation the host can fork, and go on with in a fork: its `fork` capability. */
export function canForkWith(provider: Pick<ProviderInfo, 'capabilities'>): boolean {
    return provider.capabilities.fork === true;
}

type ForkSource = Pick<ChatThreadInfo, 'provider' | 'agentSessionId'>;

/*
 * The providers a fork can go on with. The chat's own is among them only when it can fork, and with `source` only
 * when it has a conversation there; on any other one the fork reads the conversation as text.
 */
export function forkTargets(providers: readonly ProviderInfo[], source?: ForkSource): ProviderInfo[] {
    return providers.filter(
        (entry) => entry.installed && entry.capabilities.chat && canForkWith(entry) && (source?.agentSessionId !== null || entry.kind !== source.provider)
    );
}

/* What keeps the conversation of a chat from going on in a fork, whatever its turns do; null when nothing does. */
export function conversationRefusal(source: ForkSource, providers: readonly ProviderInfo[]): string | null {
    if (forkTargets(providers, source).length > 0) {
        return null;
    }

    return i18next.t(forkTargets(providers).length > 0 ? 'agent-chat:fork.refusal.noConversation' : 'agent-chat:fork.refusal.cliCannotFork');
}

/* Where a fork goes on after, as the dialog words it. */
interface ForkPoint {
    turnId: string;
    number: number;
    total: number;
    /* False while the client holds only the newest part of the thread, so `number` and `total` count from there. */
    counted: boolean;
    last: boolean;
    /* The first line of what the person asked in that turn, or the label of a turn nobody typed. */
    prompt: string | null;
}

function turnsOf(items: Record<string, ChatThreadItem>, order: readonly string[]): ChatThreadTurn[] {
    return order.flatMap((id) => {
        const item = items[id];

        return item?.kind === 'turn' ? [item] : [];
    });
}

/*
 * Why a chat cannot be forked after this turn right now, or null when it can. A turn still running,
 * or any turn in the chat, is a transcript that grows while it would be copied. Until the host named its
 * CLIs, no CLI is known to fork.
 */
export function forkRefusal(info: ChatThreadInfo | null, turn: ChatThreadItem | undefined, host: HostProviders): string | null {
    if (info === null || turn?.kind !== 'turn') {
        return i18next.t('agent-chat:fork.refusal.notInConversation');
    }

    if (!host.loaded) {
        return i18next.t('agent-chat:fork.refusal.agentsLoading');
    }

    const refusal = conversationRefusal(info, host.providers);

    if (refusal !== null) {
        return refusal;
    }

    if (turn.state === 'running' || info.activeTurnId !== null) {
        return i18next.t('agent-chat:fork.refusal.turnRunning');
    }

    return null;
}

export function summaryRefusal(state: { busy: boolean; originalPresent: boolean }): string | null {
    if (!state.originalPresent) {
        return i18next.t('agent-chat:fork.refusal.originalGone');
    }

    if (state.busy) {
        return i18next.t('agent-chat:fork.refusal.turnRunning');
    }

    return null;
}

export function forkIdsAfter(infos: Iterable<ChatThreadInfo>, chatId: string, turnId: string): string[] {
    const ids: string[] = [];

    for (const info of infos) {
        if (info.forkOf?.chatId === chatId && info.forkOf.turnId === turnId) {
            ids.push(info.chatId);
        }
    }

    return ids;
}

export function forkedTurnIds(infos: Iterable<ChatThreadInfo>, chatId: string): Set<string> {
    const turns = new Set<string>();

    for (const info of infos) {
        if (info.forkOf?.chatId === chatId) {
            turns.add(info.forkOf.turnId);
        }
    }

    return turns;
}

/* The last turn that ended, which is where a fork from the node's menu goes on after. */
export function lastSettledTurn(items: Record<string, ChatThreadItem>, order: readonly string[]): string | null {
    return turnsOf(items, order).findLast((turn) => turn.state !== 'running')?.id ?? null;
}

export function forkPointOf(items: Record<string, ChatThreadItem>, order: readonly string[], turnId: string, whole: boolean): ForkPoint | null {
    const turns = turnsOf(items, order);
    const index = turns.findIndex((turn) => turn.id === turnId);
    const turn = turns[index];

    if (turn === undefined) {
        return null;
    }

    const asked = order.map((id) => items[id]).find((item) => item?.kind === 'user' && item.turnId === turnId);
    const text = asked?.kind === 'user' ? asked.text : (turn.label ?? '');

    const prompt =
        text
            .split('\n')
            .find((line) => line.trim() !== '')
            ?.trim() ?? null;

    return { turnId, number: index + 1, total: turns.length, counted: whole, last: index === turns.length - 1, prompt };
}

/* The line at the top of the dialog: which turn, and what it was about. */
export function forkPointLabel(point: ForkPoint, maxPrompt = 60): string {
    const where = point.last
        ? i18next.t('agent-chat:fork.point.afterLast')
        : point.counted
          ? i18next.t('agent-chat:fork.point.afterTurn', { number: point.number, total: point.total })
          : i18next.t('agent-chat:fork.point.afterThis');

    if (point.prompt === null) {
        return where;
    }

    const prompt = point.prompt.length > maxPrompt ? `${clipText(point.prompt, maxPrompt - 1)}…` : point.prompt;

    return i18next.t('agent-chat:fork.point.about', { where, prompt });
}

/* The turn a row of the thread belongs to, which is the turn "Fork from here" on that row goes on after. */
export function turnIdOfRow(row: TimelineRow): string | null {
    switch (row.kind) {
        case 'turn-start':
        case 'turn-fold':
            return row.turn.id;
        case 'working':
        case 'changed-files':
        case 'forks':
            return row.turnId;
        case 'work':
        case 'work-live':
        case 'workflow':
        case 'todos':
            return row.tool.turnId;
        case 'work-card':
            return row.items[0]?.turnId ?? null;
        case 'work-group':
            return row.tools[0]?.turnId ?? null;
        case 'visual':
            return row.visual.turnId ?? null;
        case 'user':
        case 'assistant':
        case 'thinking':
        case 'subagent':
        case 'approval':
        case 'question':
        case 'secret':
            return row.item.turnId;
        default:
            return null;
    }
}

/* What a fork becomes: a chat node on a canvas, or a chat view of its own in the sidebar. */
export type ForkShape = 'node' | 'view';

/* What the dialog offers, first the default: a view forks into a view, and a node into a node or, when asked, a view. */
export function forkShapes(origin: ForkShape): ForkShape[] {
    return origin === 'view' ? ['view'] : ['node', 'view'];
}

/* A worktree the fork works in, on this branch, with or without the files as they were after the turn. */
interface ForkWorktreeChoice {
    branch: string;
    filesAfterTurn: boolean;
}

/* The CLI, model and account a fork goes on with; only what differs from the original is sent. */
export interface ForkCliChoice {
    provider: AgentKind;
    selection: ModelSelection;
    /* By id, the CLI's kind for its default account; absent leaves it to the machine. */
    account?: string;
}

function sameSelection(left: ModelSelection, right: ModelSelection): boolean {
    const ids = new Set([...Object.keys(left.options), ...Object.keys(right.options)]);

    return left.model === right.model && [...ids].every((id) => left.options[id] === right.options[id]);
}

export function forkPayload(input: {
    chatId: string;
    turnId: string;
    title: string;
    shape: ForkShape;
    worktree?: ForkWorktreeChoice | null;
    cli?: { original: ForkCliChoice; chosen: ForkCliChoice };
}): ChatForkPayload {
    const { cli, worktree } = input;
    const provider = cli !== undefined && cli.chosen.provider !== cli.original.provider ? cli.chosen.provider : null;
    const selection = cli !== undefined && (provider !== null || !sameSelection(cli.chosen.selection, cli.original.selection)) ? cli.chosen.selection : null;
    const account = cli?.chosen.account !== undefined && (provider !== null || cli.chosen.account !== cli.original.account) ? cli.chosen.account : null;

    return {
        chatId: input.chatId,
        turnId: input.turnId,
        title: input.title,
        ...(input.shape === 'view' ? { asView: true } : {}),
        ...(provider === null ? {} : { provider }),
        ...(selection === null ? {} : { selection }),
        ...(account === null ? {} : { account }),
        ...(worktree ? { worktree: { branch: worktree.branch }, ...(worktree.filesAfterTurn ? { filesAfterTurn: true } : {}) } : {})
    };
}

export function branchRefusal(branch: string, taken: readonly string[]): string | null {
    const name = branch.trim();

    if (name === '') {
        return i18next.t('agent-chat:fork.branch.unnamed');
    }

    if (taken.includes(name)) {
        return i18next.t('agent-chat:fork.branch.taken');
    }

    return null;
}
