import { errorText } from '../error-text.ts';
import { createAcpBackend, reportAcpUsage, stopsTasks, type AcpAgentSpec } from './acp-backend.ts';
import { printingAgent } from './acp-print-agent.ts';
import type { AcpPrintMode } from './acp-print-mode.ts';
import type { ApprovalDecision, BackendChange, BackendEvent, BackendHost, BackendInterrupt, BackendLaunch, ChatBackend, TurnInput } from './backend.ts';
import { atLeast } from './version.ts';

/*
 * A turn in a JSON Schema on an agent that takes none over ACP but has a print mode that does. The backend asks for it as
 * it asks every agent, with ACP's `session/prompt` and its `responseFormat`; `printingAgent` stands in for the agent's
 * process, turns that request into one run of the print mode and what the run says into the answer to it.
 */

/* On the agent's ACP process. */
interface OnAgent {
    on: 'agent';
    backend: ChatBackend;
    // As in `Printing`.
    moved: boolean;
    // The session this process opened and nothing was sent to yet; null once it is the chat's own.
    unused: string | null;
}

/* From the end of one kind of process until the other may take the turn. */
interface Moving {
    on: 'moving';
    leaving: Promise<void>;
    // What the turn goes on to, once the process before it is gone.
    next: OnAgent | Printing | null;
    promptId: string | undefined;
}

/* On runs of the print mode. */
interface Printing {
    on: 'printing';
    backend: ChatBackend;
    // The turn came to a process started for another kind of turn, which the next message must not get.
    moved: boolean;
    // The process of the run; null between two.
    pid: number | null;
    // Why the run gave no answer, for the end of its turn.
    failure: 'signed-out' | 'session-lost' | null;
    // Whether the run answered in another session than the one it was to go on in.
    strayed: boolean;
    session: Extract<BackendEvent, { type: 'session' }> | null;
}

interface Gone {
    on: 'gone';
    leaving: Promise<void>;
    // Whether the host still waits for an `exit`: after a stop, until it disposes the backend.
    tellsExit: boolean;
}

type PrintState = OnAgent | Moving | Printing | Gone;

/*
 * The backend of an agent that speaks ACP and answers in a schema only in its print mode. A chat runs on the agent's ACP
 * process, and a turn with a schema on a run of the print mode in the same session: a process started for such a turn
 * (`BackendLaunch.outputSchema`) is that run alone. A host learns only from the agent's handshake that it takes no schema
 * over ACP, so the first such turn finds the ACP process running, which then ends before the run starts, since two
 * processes in one session overwrite each other's history.
 */
class AcpPrintBackend implements ChatBackend {
    private readonly launch: BackendLaunch;
    private readonly host: BackendHost;
    private readonly spec: AcpAgentSpec;
    private readonly mode: AcpPrintMode;
    private state: PrintState;
    // What the chat runs with now, which a change in place moved on from the launch.
    private setup: BackendChange;
    // Whether this chat's own process answers in a schema either way, over ACP or in the print mode.
    takesOutputSchema: boolean;
    // Whether the ACP process said that it takes no schema and is an agent the print mode is known to work on.
    private printsSchemas = false;
    // The session as the agent knows it; null while it has none with anything said in it.
    private sessionId: string | null;
    readonly steerTurn?: (input: TurnInput) => Promise<boolean>;
    readonly stopTask?: (taskId: string) => void;

    constructor(launch: BackendLaunch, host: BackendHost, spec: AcpAgentSpec, mode: AcpPrintMode) {
        this.launch = launch;
        this.host = host;
        this.spec = spec;
        this.mode = mode;
        this.sessionId = launch.resume;
        this.takesOutputSchema = launch.outputSchema !== undefined;
        this.setup = { selection: launch.selection, runtimeMode: launch.runtimeMode };
        const state = launch.outputSchema === undefined ? this.onAgent(false) : this.onRuns(false);
        this.state = state;

        // By the spec and not by the first backend, since a process started for a run may go on as the agent's own.
        if (spec.steer !== undefined) {
            this.steerTurn = (input) => (this.state.on === 'agent' ? this.state.backend.steerTurn!(input) : Promise.resolve(false));
        }

        if (stopsTasks(spec)) {
            this.stopTask = (taskId) => this.backend?.stopTask?.(taskId);
        }
    }

    private get gone(): boolean {
        return this.state.on === 'gone';
    }

    private get backend(): ChatBackend | null {
        return this.state.on === 'agent' || this.state.on === 'printing' ? this.state.backend : null;
    }

    private onAgent(moved: boolean): OnAgent {
        const backend = createAcpBackend({
            ...this.spec,
            onOutputSchemas: (takes, version) => {
                this.printsSchemas = !takes && printsOn(this.mode, version);
                this.takesOutputSchema = takes || this.printsSchemas;
                this.spec.onOutputSchemas?.(takes, version);
            }
        })(
            { ...this.launch, ...this.setup, resume: this.sessionId },
            {
                onEvent: (event) => {
                    if (this.isCurrent(state)) {
                        this.heardAgent(state, event);
                    }
                }
            }
        );

        const state: OnAgent = { on: 'agent', backend, moved, unused: null };

        return state;
    }

    /*
     * A session nothing was sent to is no session to go on in: its agent may never have kept it, and it did not hear the
     * host's instructions. So the host hears its id only with the first message.
     */
    private heardAgent(state: OnAgent, event: BackendEvent): void {
        if (event.type === 'session.lost') {
            this.sessionId = null;
        }

        if (event.type === 'session' && event.agentSessionId !== null && event.agentSessionId !== this.sessionId) {
            state.unused = event.agentSessionId;
            this.host.onEvent({ ...event, agentSessionId: null });
        } else if (event.type === 'turn.done' && state.moved) {
            this.host.onEvent({ ...event, replaceProcess: true });
        } else {
            this.host.onEvent(event);
        }
    }

    private usedSession(state: OnAgent): void {
        if (state.unused !== null) {
            this.sessionId = state.unused;
            state.unused = null;
            this.host.onEvent({ type: 'session', agentSessionId: this.sessionId, model: null });
        }
    }

    private onRuns(moved: boolean): Printing {
        const { launch, spec, setup } = this;

        const backend = createAcpBackend({
            name: spec.name,
            ...(spec.kind === undefined ? {} : { kind: spec.kind }),
            ...(spec.env === undefined ? {} : { env: spec.env }),
            ...(spec.client === undefined ? {} : { client: spec.client }),
            ...(spec.model === undefined ? {} : { model: spec.model })
        })(
            {
                ...launch,
                ...setup,
                resume: this.sessionId,
                // None go along, which `noteServers` says.
                mcpServers: [],
                spawn: printingAgent({
                    name: spec.name,
                    mode: this.mode,
                    request: {
                        cwd: launch.cwd,
                        additionalDirectories: launch.folders ?? [],
                        model: this.agentModel(),
                        effort: typeof setup.selection.options.effort === 'string' ? setup.selection.options.effort : null,
                        runtimeMode: setup.runtimeMode
                    },
                    sessionId: () => this.sessionId,
                    onSession: (sessionId) => this.namedSession(state, sessionId),
                    onNote: (text) => this.warn(text),
                    onUsage: (usage) =>
                        reportAcpUsage(
                            spec,
                            { usage },
                            { sessionId: this.sessionId ?? '', cwd: launch.cwd, model: this.agentModel() ?? setup.selection.model }
                        ),
                    onSignedOut: () => {
                        state.failure = 'signed-out';
                    },
                    onSessionLost: () => {
                        state.failure = 'session-lost';
                    },
                    onRun: (pid) => {
                        state.pid = pid;
                    },
                    ...(launch.spawn ? { spawn: launch.spawn } : {})
                })
            },
            {
                onEvent: (event) => {
                    if (this.isCurrent(state)) {
                        this.heardRun(state, event);
                    }
                }
            }
        );

        const state: Printing = { on: 'printing', backend, moved, pid: null, failure: null, strayed: false, session: null };

        return state;
    }

    private isCurrent(state: OnAgent | Printing): boolean {
        return this.state === state || (this.state.on === 'moving' && this.state.next === state);
    }

    private agentModel(): string | null {
        const { selection } = this.setup;

        return this.spec.model === undefined ? selection.model : this.spec.model(selection);
    }

    private warn(text: string): void {
        this.host.onEvent({ type: 'note', level: 'warning', text });
    }

    private heardRun(state: Printing, event: BackendEvent): void {
        if (event.type === 'session') {
            // The id in it is the stand-in's own.
            state.session = { ...event, agentSessionId: this.sessionId };
            this.host.onEvent(state.session);
        } else if (event.type === 'turn.done') {
            this.endTurn(state, event);
        } else {
            this.host.onEvent(event);
        }
    }

    private lostText(): string {
        return `${this.spec.name} could not continue its session. Send your message again to go on in a new one.`;
    }

    private endTurn(state: Printing, event: Extract<BackendEvent, { type: 'turn.done' }>): void {
        const { failure, strayed } = state;
        state.failure = null;
        state.strayed = false;

        if (failure === 'session-lost' || strayed) {
            this.sessionId = null;

            this.host.onEvent({
                type: 'session.lost',
                text:
                    failure === 'session-lost'
                        ? `${this.spec.name} no longer has its session. The next message starts a new one.`
                        : `${this.spec.name} did not continue its session and took this message without the conversation before it. The next message starts a new session.`
            });
        }

        const signIn = failure === 'signed-out' && event.state === 'error';
        const lost = failure === 'session-lost' && event.state === 'error';

        this.host.onEvent({
            ...event,
            ...(lost ? { error: this.lostText() } : {}),
            // Only a new process gives its session the host's instructions, which a run without a session took with it.
            ...(state.moved || signIn || this.sessionId === null ? { replaceProcess: true } : {}),
            ...(signIn ? { signIn, error: `${this.spec.name} is not signed in.${this.spec.loginHint ? ` ${this.spec.loginHint}` : ''}` } : {})
        });
    }

    private namedSession(state: Printing, sessionId: string): void {
        if (this.sessionId === sessionId || !this.isCurrent(state)) {
            return;
        }

        // What it spends counts there, but the chat does not go on in it: it never heard the host's instructions.
        if (this.sessionId !== null) {
            this.sessionId = sessionId;
            state.strayed = true;

            return;
        }

        this.sessionId = sessionId;

        if (state.session !== null) {
            this.host.onEvent({ ...state.session, agentSessionId: sessionId });
        }
    }

    get running(): boolean {
        return this.state.on === 'moving' || this.backend?.running === true;
    }

    get pid(): number | null {
        return this.state.on === 'printing' ? this.state.pid : (this.backend?.pid ?? null);
    }

    start(): Promise<void> {
        return this.backend?.start() ?? Promise.reject(new Error(`${this.spec.name} is not running`));
    }

    sendTurn(input: TurnInput): void {
        const { state } = this;

        switch (state.on) {
            case 'agent':
                if (input.outputSchema !== undefined && this.printsSchemas) {
                    void this.move(state.backend, input);
                } else {
                    this.tell(state, input);
                }

                break;
            case 'printing':
                if (input.outputSchema === undefined) {
                    void this.move(state.backend, input);
                } else {
                    this.print(state, input);
                }

                break;
            default:
                this.host.onEvent({ type: 'failed', message: `${this.spec.name} is not running` });
        }
    }

    private tell(state: OnAgent, input: TurnInput): void {
        state.backend.sendTurn(input);
        this.usedSession(state);
    }

    private print(state: Printing, input: TurnInput): void {
        this.noteServers();
        state.backend.sendTurn(input);
    }

    /*
     * The one place that says what a run does with the host's MCP servers: it gets none of them. A print mode takes them
     * only from a file or its command line, and either would show their tokens to others.
     */
    private noteServers(): void {
        const names = (this.launch.mcpServers ?? []).map((server) => server.name);

        if (names.length > 0) {
            this.warn(`Ran without these MCP servers: ${names.join(', ')}. ${this.spec.name} cannot load them when it answers in a schema.`);
        }
    }

    /*
     * Ends the process there is and gives the turn to the other kind: one with a schema to the print mode, one without to the
     * agent over ACP. A host replaces the process itself as long as it knows that the agent prints, but that follows the
     * last process of any chat. No input is a compact, which only the agent over ACP can do.
     */
    private async move(from: ChatBackend, input: TurnInput | null): Promise<void> {
        const moving: Moving = { on: 'moving', leaving: from.dispose(), next: null, promptId: input?.promptId };
        this.state = moving;

        try {
            await moving.leaving;

            // Stopped or disposed meanwhile, here and below.
            if (this.state !== moving) {
                return;
            }

            const resumed = this.sessionId;
            const next = input?.outputSchema === undefined ? this.onAgent(true) : this.onRuns(true);
            moving.next = next;
            await next.backend.start();

            if (this.state !== moving) {
                return;
            }

            this.state = next;

            if (input !== null && next.on === 'printing') {
                this.print(next, input);
            } else if (resumed !== null && this.sessionId === null) {
                // The host reads the conversation to the new session with its next message; this one is already on its way.
                this.endUnsent(
                    input?.promptId,
                    'error',
                    input === null ? `${this.spec.name} could not continue its session, so there is nothing to compact.` : this.lostText()
                );
            } else if (input === null) {
                next.backend.compact();
            } else if (next.on === 'agent') {
                this.tell(next, input);
            }
        } catch (error) {
            if (!this.gone) {
                void this.dispose();
                this.endUnsent(input?.promptId, 'error', errorText(error));
            }
        }
    }

    /* The end of a turn whose message reached no process; the next one gets a new process. */
    private endUnsent(promptId: string | undefined, state: 'aborted' | 'error', error?: string): void {
        this.host.onEvent({
            type: 'turn.done',
            ...(promptId === undefined ? {} : { promptId }),
            state,
            costUsd: 0,
            ...(error === undefined ? {} : { error }),
            replaceProcess: true
        });
    }

    compact(): void {
        if (this.state.on === 'printing') {
            void this.move(this.state.backend, null);
        } else {
            // Says nothing to a new session that a later run could go on from, so that one stays unused.
            this.backend?.compact();
        }
    }

    async reconfigure(change: BackendChange): Promise<boolean> {
        if (this.state.on !== 'agent' || !(await this.state.backend.reconfigure!(change))) {
            return false;
        }

        this.setup = change;

        return true;
    }

    interrupt(stop?: BackendInterrupt): void {
        const { state } = this;

        if (state.on === 'moving') {
            void this.dispose();
            this.endUnsent(state.promptId, 'aborted');
        } else {
            this.backend?.interrupt(stop);
        }
    }

    respondApproval(requestId: string, decision: ApprovalDecision, message?: string): boolean {
        return this.backend?.respondApproval(requestId, decision, message) ?? false;
    }

    respondQuestion(requestId: string, answers: Record<string, string>): boolean {
        return this.backend?.respondQuestion(requestId, answers) ?? false;
    }

    declineRequest(requestId: string, message: string): boolean {
        return this.backend?.declineRequest?.(requestId, message) ?? false;
    }

    stop(): void {
        if (this.state.on !== 'moving') {
            this.backend?.stop();

            return;
        }

        void this.leave(true).then((gone) => {
            if (gone.tellsExit) {
                this.host.onEvent({ type: 'exit', exitCode: 0 });
            }
        });
    }

    async dispose(): Promise<void> {
        await this.leave(false);
    }

    private async leave(tellsExit: boolean): Promise<Gone> {
        const { state } = this;

        if (state.on === 'gone') {
            state.tellsExit = tellsExit;
            await state.leaving;

            return state;
        }

        const leaving = state.on === 'moving' ? Promise.all([state.leaving, state.next?.backend.dispose()]).then(() => undefined) : state.backend.dispose();

        const gone: Gone = { on: 'gone', leaving, tellsExit };
        this.state = gone;
        await leaving;

        return gone;
    }
}

/* Whether the print mode was checked on this version of the agent. */
export function printsOn(mode: AcpPrintMode, version: string | null): boolean {
    return mode.since === undefined || (version !== null && atLeast(version, mode.since));
}

/* The `createBackend` of a provider whose agent speaks ACP and answers in a schema only in its print mode. */
export function createAcpPrintBackend(spec: AcpAgentSpec, mode: AcpPrintMode): (launch: BackendLaunch, host: BackendHost) => ChatBackend {
    return (launch, host) => new AcpPrintBackend(launch, host, spec, mode);
}
