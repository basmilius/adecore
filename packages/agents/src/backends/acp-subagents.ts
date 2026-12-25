import { isRecord } from '@adecore/utils/record';
import { z } from 'zod';
import type { AcpPermission, AcpProtocol } from './acp-protocol.ts';
import type { ApprovalDecision, BackendEvent } from './backend.ts';
import { rpcErrorText } from './json-rpc-transport.ts';

const FrameSchema = z.looseObject({ sessionId: z.string(), update: z.looseObject({ sessionUpdate: z.string() }) });

const StateSchema = z.looseObject({ state: z.string(), stopReason: z.string().nullish() });

const AnnouncementSchema = z.looseObject({
    sessionId: z.string(),
    title: z.string().nullish(),
    description: z.string().nullish(),
    state: StateSchema.nullish()
});

interface Child {
    sessionId: string;
    // The row of the child in the thread, which everything it does hangs under.
    ref: string;
    protocol: AcpProtocol;
    running: boolean;
    // The last message of the run, which is what the child hands back.
    said: string | null;
}

type Answer = { rpcId: number | string; result: unknown; events: BackendEvent[] };

/*
 * The sessions an agent opens for the agents it delegates to. The agent announces each one on the session that owns
 * it (`subagent_update`) and then sends that child's updates on the same connection under the child's own session id.
 * Each child becomes a subagent row with its messages and calls under it. A child is only read: nothing here prompts
 * one, and only its permission requests go back to it.
 */
export class AcpSubagents {
    private readonly create: () => AcpProtocol;
    private readonly children = new Map<string, Child>();

    // `create` makes the reader of one child's updates, set up as the one of the session that owns it.
    constructor(create: () => AcpProtocol) {
        this.create = create;
    }

    /* The events of a frame that announces a child or comes from one; null for a frame that is neither. */
    update(rootSessionId: string, params: unknown): BackendEvent[] | null {
        const frame = FrameSchema.safeParse(params);

        if (!frame.success) {
            return null;
        }

        const { sessionId, update } = frame.data;
        const sender = this.children.get(sessionId) ?? null;

        if (update.sessionUpdate === 'subagent_update') {
            if (sender === null && sessionId !== rootSessionId) {
                return null;
            }

            const announced = AnnouncementSchema.safeParse(update);

            return announced.success ? this.announce(sender, announced.data) : [];
        }

        if (sender === null) {
            return null;
        }

        if (update.sessionUpdate === 'state_update') {
            const state = StateSchema.safeParse(update);

            return state.success ? this.state(sender, state.data) : [];
        }

        return this.placed(sender, sender.protocol.update(sessionId, params));
    }

    private announce(owner: Child | null, announced: z.infer<typeof AnnouncementSchema>): BackendEvent[] {
        const events: BackendEvent[] = [];
        let child = this.children.get(announced.sessionId);

        if (child === undefined) {
            child = { sessionId: announced.sessionId, ref: `subagent-${announced.sessionId}`, protocol: this.create(), running: true, said: null };
            this.children.set(child.sessionId, child);

            events.push({
                type: 'tool.started',
                ref: child.ref,
                name: 'Agent',
                input: { description: announced.title ?? announced.description ?? '' },
                parentRef: owner?.ref ?? null
            });
        }

        return announced.state ? [...events, ...this.state(child, announced.state)] : events;
    }

    /* A child that went idle settles its row with what it said last; one the agent uses again runs under the same row. */
    private state(child: Child, state: z.infer<typeof StateSchema>): BackendEvent[] {
        if (state.state === 'running') {
            if (child.running) {
                return [];
            }

            child.running = true;

            return [{ type: 'task.started', ref: child.ref, description: null, subagentType: null, prompt: null, background: false, resumed: true }];
        }

        if (state.state !== 'idle' || !child.running) {
            return [];
        }

        child.running = false;
        // Ends the child's last message, which is still open while nothing came after it.
        const events = this.placed(child, child.protocol.finish({ stopReason: 'end_turn' }, undefined));
        const broke = state.stopReason === 'error';
        const failed = broke || state.stopReason === 'cancelled' || state.stopReason === 'refusal';
        const reason = broke && isRecord(state.error) ? rpcErrorText(state.error) : null;
        const output = [child.said, reason].filter((part) => part !== null).join('\n\n') || null;
        events.push({ type: 'tool.done', ref: child.ref, output, state: failed ? 'error' : 'done' });
        child.said = null;

        return events;
    }

    /* A child's events under its row. What only a session of its own has (a turn, a title, a model, its usage) is left out. */
    private placed(child: Child, events: readonly BackendEvent[]): BackendEvent[] {
        const ref = (own: string): string => `${child.ref}:${own}`;

        return events.flatMap((event): BackendEvent[] => {
            switch (event.type) {
                case 'text.done':
                    child.said = event.text;

                    return [{ ...event, ref: ref(event.ref), parentRef: child.ref }];
                case 'tool.started':
                    return [{ ...event, ref: ref(event.ref), parentRef: child.ref }];
                case 'tool.done':
                    return [{ ...event, ref: ref(event.ref) }];
                case 'approval.requested':
                    return [{ ...event, ref: event.ref === null ? null : ref(event.ref) }];
                default:
                    return [];
            }
        });
    }

    /* A permission request of a child; null for one of another session. */
    permission(rpcId: number | string, params: unknown, mcpServers: readonly string[]): AcpPermission | null {
        const sessionId = z.looseObject({ sessionId: z.string() }).safeParse(params);
        const child = sessionId.success ? this.children.get(sessionId.data.sessionId) : undefined;
        const permission = child?.protocol.permission(rpcId, child.sessionId, params, mcpServers) ?? null;

        return child === undefined || permission === null ? null : { ...permission, events: this.placed(child, permission.events) };
    }

    private asked(requestId: string): Child | null {
        return [...this.children.values()].find((child) => child.protocol.hasPermission(requestId)) ?? null;
    }

    hasPermission(requestId: string): boolean {
        return this.asked(requestId) !== null;
    }

    answer(requestId: string, decision: ApprovalDecision): Answer | null {
        const child = this.asked(requestId);
        const answer = child?.protocol.answer(requestId, decision) ?? null;

        return child === null || answer === null ? null : { ...answer, events: this.placed(child, answer.events) };
    }

    cancelRequests(): Array<{ requestId: string; rpcId: number | string; result: unknown }> {
        return [...this.children.values()].flatMap((child) => child.protocol.cancelRequests());
    }

    clear(): void {
        this.children.clear();
    }
}
