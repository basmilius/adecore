import { randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { attachmentImageMime, type ChatGoal, type ChatGoalAction, type ChatOutputSchema, type ChatSkill, type ModelSelection } from '@adecore/agent-contracts';
import { withTimeout } from '@adecore/utils/async';
import { isRecord } from '@adecore/utils/record';
import { ChatError } from '../chat-error.ts';
import { systemClock } from '../clock.ts';
import { errorText } from '../error-text.ts';
import { jsonAnswer } from '../output-schema.ts';
import type { ApprovalDecision, BackendChange, BackendEvent, BackendHost, BackendLaunch, ChatBackend, TurnInput } from './backend.ts';
import { codexMcpArgs } from './cli-mcp.ts';
import { codexGoal, CodexProtocol, spentUntil } from './codex-protocol.ts';
import { codexTextResetAt, codexTimeZone } from './codex-reset.ts';
import { CodexTransport, type CodexClientInfo, type CodexFrame } from './codex-transport.ts';
import { codexFrom, codexFrom0166, codexServiceTier, codexThreadOptions, codexVersionIn } from './codex.ts';
import { attachmentNote, lastSkillToken } from './input.ts';
import { JsonRpcError, resumeFailure } from './json-rpc-transport.ts';
import { CODEX_READ_TIMEOUT_MS } from './limits-probe.ts';
import { readCodexLimitsAnswer } from './limits.ts';

const SUGGESTION_PROMPT = [
    'Predict the next message the user is most likely to send you in this conversation.',
    "Answer with only that message, in the user's own words and language, at most one short sentence.",
    'Answer with nothing when there is no obvious next step.'
].join(' ');

function textInput(text: string) {
    return [{ type: 'text', text, text_elements: [] }];
}

/* The enabled skills of a `skills/list` answer; Codex reports one entry per folder it was asked about. */
function parseSkillsList(result: unknown): ChatSkill[] {
    const data = isRecord(result) && Array.isArray(result.data) ? result.data : [];
    const skills = new Map<string, ChatSkill>();

    for (const entry of data) {
        for (const skill of isRecord(entry) && Array.isArray(entry.skills) ? entry.skills : []) {
            if (!isRecord(skill) || typeof skill.name !== 'string' || skill.enabled === false || skills.has(skill.name)) {
                continue;
            }

            skills.set(skill.name, {
                name: skill.name,
                description: typeof skill.description === 'string' ? skill.description : '',
                source: skill.pluginId ? 'plugin' : skill.scope === 'repo' ? 'project' : 'user'
            });
        }
    }

    return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
}

type GoalCommand = { kind: 'show' } | { kind: 'clear' } | { kind: 'pause' } | { kind: 'resume' } | { kind: 'set'; objective: string };

// The words Claude Code 2.1.296 takes for clearing a goal; Codex reads the same, so `/goal` means one thing in every chat.
const CLEAR_WORDS = new Set(['clear', 'stop', 'off', 'reset', 'none', 'cancel']);

// Pages of `thread/backgroundTerminals/list` read before giving up, so a cursor that never ends cannot loop.
const LIVE_TERMINAL_PAGES = 20;

/* A `/goal` message the way the CLIs read one: a bare `/goal` shows the goal, a control word acts on it, and anything else is a new objective. Null for any other message. */
export function parseGoalCommand(text: string): GoalCommand | null {
    const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim());

    if (!match) {
        return null;
    }

    const argument = (match[1] ?? '').trim();
    const word = argument.toLowerCase();

    if (word === '') {
        return { kind: 'show' };
    }

    if (CLEAR_WORDS.has(word)) {
        return { kind: 'clear' };
    }

    if (word === 'pause' || word === 'resume') {
        return { kind: word };
    }

    return { kind: 'set', objective: argument };
}

function goalLine(goal: ChatGoal): string {
    return `Goal ${goal.status.replace('-', ' ')}: ${goal.objective}`;
}

interface CodexBackendOptions {
    // How the host names itself in `initialize`.
    client: CodexClientInfo;
    // What the installed Codex's `--version` said; absent or null while unknown.
    version?: string | null;
}

function isThreadArchived(error: unknown): boolean {
    return error instanceof JsonRpcError && /is archived/i.test(error.message);
}

/*
 * Whether Codex can never resume the thread: it is missing, still archived or without a history to read. Codex
 * 0.179.0 has no code for these, since -32600 also stands for parameters it refused.
 */
function isThreadLost(error: unknown): error is JsonRpcError {
    return (
        error instanceof JsonRpcError &&
        (isThreadArchived(error) || /no rollout found|thread not found|rollout at .* is empty|does not start with session metadata/i.test(error.message))
    );
}

/* The arguments that load the launch's MCP servers into an app-server, which reads them from its command line and the token from its environment. */
function mcpArgsOf(launch: BackendLaunch, version: string | null): { args: string[]; skipped: string[] } {
    const args: string[] = [];
    const skipped: string[] = [];

    for (const server of launch.mcpServers ?? []) {
        if (server.tokenVariable === undefined) {
            skipped.push(server.name);
        } else {
            args.push(
                ...codexMcpArgs(
                    { name: server.name, url: server.url, tokenVariable: server.tokenVariable, directTools: server.directTools === true },
                    server.allowTools === true,
                    version
                )
            );
        }
    }

    return { args, skipped };
}

/* A turn this side asked for: whose prompt it answers, null for one that is no prompt, and the schema it answers in. */
interface AskedTurn {
    promptId: string | null;
    outputSchema: ChatOutputSchema | undefined;
}

/*
 * One `codex app-server` process on JSON-RPC over stdio. `start` handshakes (initialize, then
 * thread/start or thread/resume) before the first turn goes out, so every later request knows the
 * thread id. What the host tells the agent goes in as the thread's developer instructions, which
 * Codex keeps with the thread. The runtime modes are an approval policy plus a sandbox.
 */
export class CodexBackend implements ChatBackend {
    readonly acknowledgesTurns = true;
    private readonly launch: BackendLaunch;
    private readonly host: BackendHost;
    private readonly protocol: CodexProtocol;
    private readonly client: CodexClientInfo;
    // What the last probe of the installed Codex read, or else what the process says of itself.
    private version: string | null;
    // What the process runs on now, which `reconfigure` moves on from the launch.
    private selection: ModelSelection;
    private asked: AskedTurn | null = null;
    // The same turn once Codex started it, under the name Codex ends it with.
    private askedRunning: (AskedTurn & { turnId: string }) | null = null;
    // Events held in order behind an image being saved or a limit's reset being read.
    private ordered: Promise<void> | null = null;
    private transport: CodexTransport | null = null;
    // While a resume waits for its answer, an exit fails the start and is no event, so the chat can still answer it with a new session.
    private resuming = false;
    private threadId = '';
    // Codex ignores developer instructions on `thread/resume` (measured on 0.154 and 0.163), so the first prompt of a resumed process carries them.
    private contextPending: string | null = null;
    private imageInputSupported: boolean | null = null;
    // The cyber access programs `model/list` offers, by model.
    private readonly cyberPrograms = new Map<string, string[]>();
    /* A turn asked for that Codex has not named yet; `turn/interrupt` needs that name. */
    private turnUnnamed = false;
    /* A stop that came in while the turn was unnamed, sent once `turn/started` names it. */
    private interruptOwed = false;
    // The thread's goal as Codex last reported it, which a stop pauses first so Codex opens no turn after it.
    private goalNow: ChatGoal | null = null;
    // A turn Codex opened by itself, such as a goal turn that on a resume (Codex 0.166.0) is already running once the handshake ends.
    private selfTurnId: string | null = null;
    // A prompt that came in during that turn while the goal is active, or during the turn a late answer started; a `turn/start` beside it would collide, so it goes out once the turn ends.
    private heldPrompt: { nativeInput: unknown[]; promptId: string | undefined; context: string | null; outputSchema: ChatOutputSchema | undefined } | null =
        null;
    // The `/goal` command at work, whose turn a Stop can overtake while its goal requests still run.
    private goalCommand: { stopped: boolean } | null = null;
    // Steers Codex answered but has not written down yet, by the id it echoes on the user message once it did.
    private readonly unechoedSteers = new Map<string, (taken: boolean) => void>();
    // Steers that came in while the turn was unnamed; false when it ended or was stopped before they could go out.
    private readonly unnamedSteers = new Set<(named: boolean) => void>();

    constructor(launch: BackendLaunch, host: BackendHost, options: CodexBackendOptions) {
        this.launch = launch;
        this.host = host;
        this.client = options.client;
        this.version = options.version ?? null;
        this.selection = launch.selection;
        this.protocol = new CodexProtocol(launch.generation);
        this.threadId = launch.resume ?? '';
    }

    get running(): boolean {
        return this.transport !== null;
    }

    get pid(): number | null {
        return this.transport?.pid ?? null;
    }

    async start(): Promise<void> {
        if (this.transport) {
            return;
        }

        const mcp = mcpArgsOf(this.launch, this.version);

        const transport = new CodexTransport({
            command: [...this.launch.command, ...mcp.args],
            cwd: this.launch.cwd,
            env: this.launch.env,
            ...(this.launch.spawn ? { spawn: this.launch.spawn } : {}),
            onError: (error) => this.fail(error),
            onFrame: (frame) => this.handleFrame(transport, frame),
            onExit: (exitCode, stderr, signal) => this.handleExit(transport, exitCode, stderr, signal)
        });

        this.transport = transport;

        for (const name of mcp.skipped) {
            this.emit({
                type: 'note',
                level: 'warning',
                text: `The MCP server "${name}" needs a token variable to go to Codex, so this chat starts without it.`
            });
        }

        try {
            await this.handshake(transport);
        } catch (error) {
            // A chat that failed to start drops this backend, so nothing else would end an app-server stuck in its handshake.
            if (this.transport === transport) {
                this.transport = null;
                void transport.dispose();
            }

            throw error;
        }
    }

    private async handshake(transport: CodexTransport): Promise<void> {
        const initialized = await transport.request('initialize', {
            clientInfo: this.client,
            capabilities: { experimentalApi: true, requestAttestation: false }
        });
        this.protocol.codexHome = isRecord(initialized) && typeof initialized.codexHome === 'string' ? initialized.codexHome : null;
        // A chat may start before anything probed Codex, and without a version its thread would name no reviewer.
        this.version ??= isRecord(initialized) ? codexVersionIn(initialized.userAgent) : null;
        transport.notify('initialized', {});
        const tier = codexServiceTier(this.launch.selection);

        const params = {
            cwd: this.launch.cwd,
            model: this.launch.selection.model,
            ...(tier === null ? {} : { serviceTier: tier }),
            ...codexThreadOptions(this.launch.runtimeMode, this.version),
            // Codex 0.166.0 has its plan tool off by default and sends no `turn/plan/updated` without it.
            ...(codexFrom0166(this.version) ? { config: { 'tools.update_plan.enabled': true } } : {})
        };

        // `threadSource` exists from 0.129.0 on, and only a new thread takes it.
        const startParams = {
            ...params,
            ...(this.launch.instructions === null ? {} : { developerInstructions: this.launch.instructions }),
            ...(this.launch.subagent === true && codexFrom(this.version, 129) ? { threadSource: 'subagent' } : {})
        };

        let result: unknown;

        if (this.launch.resume) {
            try {
                this.resuming = true;
                result = await this.resumeThread(transport, { threadId: this.launch.resume, excludeTurns: true, ...params });
                this.contextPending = await this.resumeContext(transport, this.launch.resume);
            } catch (error) {
                if (!isThreadLost(error)) {
                    throw resumeFailure(error, transport);
                }

                result = await transport.request('thread/start', startParams);
                this.emit({ type: 'session.lost', text: `Codex could not resume its thread (${errorText(error)}). Started a new one.` });
            } finally {
                this.resuming = false;
            }
        } else {
            result = await transport.request('thread/start', startParams);
        }

        this.imageInputSupported = await this.readImageSupport(transport);

        for (const event of this.protocol.threadReady(result, params.sandbox)) {
            if (event.type === 'session' && event.agentSessionId) {
                this.threadId = event.agentSessionId;
            }

            this.emit(event);
        }

        // A thread that ran in another mode still names the person, and in `auto` nobody named one now.
        if (this.launch.resume && this.launch.runtimeMode === 'auto' && isRecord(result) && result.approvalsReviewer === 'user') {
            await this.restoreReviewer(transport, params).catch(() => {
                // The person goes on answering, which is the safe side.
            });
        }

        await this.readGoal(transport).catch(() => {
            // An app-server without goals, or with the feature turned off, has none to report.
        });
    }

    /* Resumes a thread, one a person archived after taking it out of the archive. */
    private async resumeThread(transport: CodexTransport, params: { threadId: string } & Record<string, unknown>): Promise<unknown> {
        try {
            return await transport.request('thread/resume', params);
        } catch (error) {
            if (!isThreadArchived(error)) {
                throw error;
            }

            try {
                await transport.request('thread/unarchive', { threadId: params.threadId });
            } catch (refusal) {
                throw refusal instanceof JsonRpcError ? error : refusal;
            }

            return transport.request('thread/resume', params);
        }
    }

    /*
     * Gives the resumed thread the reviewer a new one would get. Codex says which only in the answer to a new thread, so
     * an ephemeral one asks for it; naming `auto_review` outright would force it on a session Codex finds unfit for it.
     */
    private async restoreReviewer(transport: CodexTransport, params: Record<string, unknown>): Promise<void> {
        const probe = await transport.request('thread/start', { ...params, ephemeral: true });

        if (!isRecord(probe) || !isRecord(probe.thread)) {
            return;
        }

        void transport.request('thread/unsubscribe', { threadId: probe.thread.id }).catch(() => undefined);

        if (typeof probe.approvalsReviewer === 'string' && probe.approvalsReviewer !== 'user') {
            await transport.request('thread/settings/update', { threadId: this.threadId, approvalsReviewer: probe.approvalsReviewer });
        }
    }

    /*
     * A developer message outranks the thread's first instructions, where a note in front of the prompt loses to
     * them; an app-server without `thread/inject_items` gets the instructions in front of the prompt after all.
     */
    private async resumeContext(transport: CodexTransport, threadId: string): Promise<string | null> {
        const instructions = this.launch.resumeInstructions ?? null;

        if (instructions !== null) {
            try {
                const items = [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] }];
                await transport.request('thread/inject_items', { threadId, items });
            } catch (error) {
                if (!(error instanceof JsonRpcError)) {
                    throw error;
                }

                return [instructions, this.launch.resumeNote].filter((part) => part !== null).join('\n\n');
            }
        }

        return this.launch.resumeNote;
    }

    private async readGoal(transport: CodexTransport): Promise<ChatGoal | null> {
        const result = await transport.request('thread/goal/get', { threadId: this.threadId });
        const goal = codexGoal(isRecord(result) ? result.goal : null);

        if (this.transport === transport) {
            this.emit({ type: 'goal', goal });
        }

        return goal;
    }

    private turnInput(input: TurnInput): unknown[] {
        const images = input.attachments.filter((attachment) => attachmentImageMime(attachment) !== null);

        if (images.length > 0 && this.imageInputSupported === false) {
            throw new Error(`${this.launch.modelName} does not support image input. Choose a model that accepts images.`);
        }

        for (const attachment of images) {
            try {
                accessSync(attachment.path, constants.R_OK);
            } catch {
                throw new Error(`Could not read attached image "${attachment.name}". Attach it again and retry.`);
            }
        }

        const parts: string[] = [];

        if (this.contextPending !== null) {
            parts.push(`${this.contextPending}\n\n`);
        }

        if (input.preamble !== null) {
            parts.push(`${input.preamble}\n\n`);
        }

        parts.push(input.text);
        const note = attachmentNote(input.attachments, input.text);

        if (note !== '') {
            parts.push(`\n\n${note}`);
        }

        return [...textInput(parts.join('')), ...images.map((attachment) => ({ type: 'localImage', path: attachment.path }))];
    }

    /* The input with the pending context in it, which whoever sends it puts back when Codex does not take it. */
    private takeInput(input: TurnInput): { nativeInput: unknown[]; context: string | null } {
        const nativeInput = this.turnInput(input);
        const context = this.contextPending;
        this.contextPending = null;

        return { nativeInput, context };
    }

    private dropHeldPrompt(): void {
        this.contextPending ??= this.heldPrompt?.context ?? null;
        this.heldPrompt = null;
    }

    sendTurn(input: TurnInput): void {
        // TUI menus are not model instructions; explain the missing host flow instead of spending a turn on it.
        if (
            this.transport &&
            input.attachments.length === 0 &&
            input.mentions.length === 0 &&
            input.skills.length === 0 &&
            /^\/usage(?:[ \t]+[^\r\n]*)?$/.test(input.text.trim())
        ) {
            this.reply(
                input.promptId,
                'This chat does not support the /usage menu. Open Codex in a terminal and run /usage to view account activity or use an available earned rate-limit reset.'
            );

            return;
        }

        const command = input.attachments.length === 0 ? parseGoalCommand(input.text) : null;

        if (command !== null) {
            // Codex opens every goal turn after the first by itself, with no way to give it a schema, so the answer that
            // counts would come without one.
            if (input.outputSchema !== undefined && (command.kind === 'set' || command.kind === 'resume')) {
                throw new ChatError('output-schema-unsupported', 'Codex cannot answer in a JSON Schema while it works toward a goal');
            }

            void this.runGoalCommand(command, input);

            return;
        }

        const { nativeInput, context } = this.takeInput(input);

        const running = this.turnUnnamed ? this.asked : this.askedRunning;
        const answering = running !== null && running.promptId === null;

        // Of the turns Codex opened itself only a goal turn is known to collide (the 0.166.0 goal-resume capture); any other
        // takes the prompt as before. The turn of a late answer has a schema of its own, which the prompt must not replace.
        if (answering || (this.selfTurnId !== null && this.goalNow?.status === 'active')) {
            this.heldPrompt = { nativeInput, promptId: input.promptId, context, outputSchema: input.outputSchema };

            return;
        }

        this.startTurn(nativeInput, input.promptId, input.outputSchema);
    }

    private startTurn(nativeInput: unknown[], promptId: string | undefined, outputSchema: ChatOutputSchema | undefined): void {
        this.turnUnnamed = true;
        this.asked = { promptId: promptId ?? null, outputSchema };
        this.request('turn/start', this.turnStartParams(nativeInput, outputSchema), () => this.acceptPrompt(promptId));
    }

    private turnStartParams(nativeInput: unknown[], outputSchema: ChatOutputSchema | undefined): Record<string, unknown> {
        const effort = this.selection.options.effort;
        const tier = codexServiceTier(this.selection);
        const cyber = this.cyberProgram(this.selection.model);

        return {
            threadId: this.threadId,
            input: nativeInput,
            model: this.selection.model,
            ...(typeof effort === 'string' ? { effort } : {}),
            ...(tier === null ? {} : { serviceTier: tier }),
            ...(cyber === null ? {} : { cyberAccessProgram: cyber }),
            ...(outputSchema === undefined ? {} : { outputSchema })
        };
    }

    /*
     * `/goal` through the app-server's goal calls, as Codex's own TUI does. A new objective or a resume
     * starts the first goal turn itself, with this chat's settings, and only then makes the goal active:
     * Codex opens every later turn on its own, and one it opened before this turn would take the old
     * settings. Every other form settles at once with a reply, no turn of the model's. A Stop ends the command where it is.
     */
    private async runGoalCommand(command: GoalCommand, input: TurnInput): Promise<void> {
        const transport = this.transport;

        if (!transport) {
            this.emit({ type: 'failed', message: 'Codex is not running' });

            return;
        }

        const threadId = this.threadId;
        const run = { stopped: false };
        this.goalCommand = run;

        try {
            const current = await this.readGoal(transport);

            if (run.stopped) {
                return;
            }

            if (command.kind === 'show') {
                this.reply(input.promptId, current === null ? 'No goal is set.' : goalLine(current));

                return;
            }

            if (command.kind === 'clear') {
                const result = await transport.request('thread/goal/clear', { threadId, origin: 'user' });
                this.emit({ type: 'goal', goal: null });

                if (run.stopped) {
                    return;
                }

                this.reply(input.promptId, isRecord(result) && result.cleared === true ? 'Goal cleared.' : 'No goal to clear.');

                return;
            }

            if (current === null && command.kind !== 'set') {
                this.reply(input.promptId, 'No goal is set. Set one with /goal and the objective.');

                return;
            }

            if (command.kind === 'pause') {
                await this.setGoal(transport, { status: 'paused' });

                if (run.stopped) {
                    return;
                }

                this.reply(input.promptId, 'Goal paused. /goal resume takes it up again.');

                return;
            }

            if (command.kind === 'set') {
                // A new objective starts over, its tokens and time included.
                if (current !== null) {
                    await transport.request('thread/goal/clear', { threadId, origin: 'user' });

                    if (run.stopped) {
                        return;
                    }
                }

                await this.setGoal(transport, { objective: command.objective, status: 'paused' });
            }

            if (run.stopped) {
                return;
            }

            const nativeInput = command.kind === 'set' ? this.takeInput({ ...input, text: command.objective }).nativeInput : [];
            this.turnUnnamed = true;
            this.asked = { promptId: input.promptId ?? null, outputSchema: undefined };
            await transport.request('turn/start', this.turnStartParams(nativeInput, undefined));

            if (this.transport !== transport) {
                return;
            }

            this.acceptPrompt(input.promptId);

            if (run.stopped) {
                return;
            }

            await this.setGoal(transport, { status: 'active' });

            if (run.stopped) {
                await this.setGoal(transport, { status: 'paused' });
            }
        } catch (error) {
            if (this.transport === transport) {
                this.emit({ type: 'failed', message: errorText(error) });
            }
        } finally {
            if (this.goalCommand === run) {
                this.goalCommand = null;
            }
        }
    }

    /* A turn that ends with what the host said, for a command no model answers. */
    private reply(promptId: string | undefined, text: string): void {
        if (promptId !== undefined) {
            this.emit({ type: 'turn.accepted', promptId });
        }

        this.emit({ type: 'text.done', ref: `goal-${randomUUID()}`, text });
        this.emit({ type: 'turn.done', ...(promptId === undefined ? {} : { promptId }), state: 'done', costUsd: 0 });
    }

    async goal(action: ChatGoalAction): Promise<void> {
        const transport = this.transport;

        if (!transport) {
            throw new Error('Codex is not running');
        }

        if (action === 'clear') {
            await transport.request('thread/goal/clear', { threadId: this.threadId, origin: 'user' });

            if (this.transport === transport) {
                this.emit({ type: 'goal', goal: null });
            }

            return;
        }

        await this.setGoal(transport, { status: action === 'pause' ? 'paused' : 'active' });
    }

    private async setGoal(transport: CodexTransport, params: { status: 'active' | 'paused'; objective?: string }): Promise<void> {
        const result = await transport.request('thread/goal/set', { threadId: this.threadId, origin: 'user', ...params });

        if (this.transport === transport) {
            this.emit({ type: 'goal', goal: codexGoal(isRecord(result) ? result.goal : null) });
        }
    }

    async steerTurn(input: TurnInput): Promise<boolean> {
        // Codex loads a `$skill` as a turn starts, so in a steer the name would stay plain text.
        if (lastSkillToken(input.text, input.skills) !== null) {
            return false;
        }

        // A steer has to name its turn, and Codex names one only after it took the prompt.
        if (this.transport && this.turnUnnamed && !(await this.turnNamed())) {
            return false;
        }

        const transport = this.transport;
        const turnId = this.protocol.turnId;

        if (!transport || !turnId || this.turnUnnamed) {
            return false;
        }

        const { nativeInput, context } = this.takeInput(input);
        let taken = false;

        // Codex 0.177.1 answers a steer before it writes the message down, and a stop in between drops it; only the
        // echoed id on the user message says it was taken. No older version was checked for the id.
        const clientId = codexFrom(this.version, 177) ? (input.promptId ?? randomUUID()) : null;
        const echoed = clientId === null ? null : new Promise<boolean>((resolve) => this.unechoedSteers.set(clientId, resolve));

        try {
            await transport.request('turn/steer', {
                threadId: this.threadId,
                expectedTurnId: turnId,
                input: nativeInput,
                ...(clientId === null ? {} : { clientUserMessageId: clientId })
            });

            taken = echoed === null || (await echoed);

            return taken;
        } catch (error) {
            if (clientId !== null) {
                this.unechoedSteers.delete(clientId);
            }

            const rejected = error instanceof JsonRpcError;

            // A compact or review turn takes no steer (codex 0.162: "cannot steer a compact turn"); the message waits for the next turn.
            if (rejected && /no active turn|not.*active|turn.*mismatch|expected.*turn|method not found|cannot steer|not steerable/i.test(error.message)) {
                return false;
            }

            throw error;
        } finally {
            if (!taken) {
                this.contextPending ??= context;
            }
        }
    }

    private acceptPrompt(promptId: string | undefined): void {
        if (promptId !== undefined && this.asked?.promptId === promptId) {
            this.emit({ type: 'turn.accepted', promptId });
        }
    }

    private fail(error: unknown): void {
        this.protocol.forgetPending();
        this.emit({ type: 'failed', message: errorText(error), processAlive: this.running });
    }

    private respond(requestId: string, rpcId: number | string, result: unknown): boolean {
        try {
            if (!this.transport) {
                throw new Error('Codex is not running');
            }

            this.transport.respond(rpcId, result);

            return true;
        } catch (error) {
            this.emit({ type: 'request.withdrawn', requestId });
            this.fail(error);

            return false;
        }
    }

    /* Whether the launch's model takes images, read from `model/list`, which also keeps the cyber programs of every model it lists. */
    private async readImageSupport(transport: CodexTransport): Promise<boolean | null> {
        let cursor: string | null = null;
        let imageSupport: boolean | null = null;
        const seen = new Set<string>();

        try {
            do {
                const result = await transport.request('model/list', { includeHidden: true, ...(cursor === null ? {} : { cursor }) });

                if (!isRecord(result) || !Array.isArray(result.data)) {
                    return imageSupport;
                }

                for (const model of result.data.filter(isRecord)) {
                    const programs = isRecord(model.availableAccessPrograms) ? model.availableAccessPrograms.cyber : null;

                    if (typeof model.model === 'string' && Array.isArray(programs)) {
                        this.cyberPrograms.set(
                            model.model,
                            programs.filter((program): program is string => typeof program === 'string')
                        );
                    }

                    if (model.model === this.launch.selection.model && Array.isArray(model.inputModalities)) {
                        imageSupport = model.inputModalities.includes('image');
                    }
                }

                cursor = typeof result.nextCursor === 'string' ? result.nextCursor : null;

                if (cursor !== null) {
                    if (seen.has(cursor)) {
                        return imageSupport;
                    }

                    seen.add(cursor);
                }
            } while (cursor !== null);
        } catch {
            // Older app-servers may not report modalities; their turn response remains authoritative.
        }

        return imageSupport;
    }

    /*
     * The cyber access program a turn on this model sends, as Codex's own clients pick it: `standard` when
     * `model/list` offers it, else the first one offered. Null for a model with no list, which leaves Codex its automatic
     * behavior, and before 0.156.0, which lists none.
     */
    private cyberProgram(model: string): string | null {
        const programs = codexFrom(this.version, 156) ? (this.cyberPrograms.get(model) ?? []) : [];

        return programs.includes('standard') ? 'standard' : (programs[0] ?? null);
    }

    compact(): void {
        this.turnUnnamed = true;
        this.asked = null;
        this.request('thread/compact/start', { threadId: this.threadId });
    }

    /*
     * Codex predicts no next prompt by itself, so one low-effort response on a hidden fork of the thread asks for it,
     * reading the turn's prompt cache. A Codex without `thread/sample`, or a turn that moved on, gives nobody a suggestion.
     */
    private suggestNext(transport: CodexTransport, turnId: string): void {
        if (!this.launch.promptSuggestions || this.threadId === '') {
            return;
        }

        const params = { threadId: this.threadId, expectedTurnId: turnId, prompt: SUGGESTION_PROMPT, effort: 'low' };

        void transport
            .request('thread/sample', params)
            .then((result) => {
                const text = isRecord(result) && typeof result.text === 'string' ? result.text.trim() : '';

                if (this.transport === transport && text !== '') {
                    this.host.onEvent({ type: 'prompt.suggestion', text });
                }
            })
            .catch(() => undefined);
    }

    /* Asks Codex which terminals still run once a turn left some behind, and ends the rows of those whose process is gone. */
    private settleGoneTerminals(transport: CodexTransport): void {
        void this.liveTerminals(transport)
            .then((live) => {
                if (this.transport !== transport) {
                    return;
                }

                for (const event of this.protocol.settleGoneTerminals(live)) {
                    this.emit(event);
                }
            })
            // A Codex that cannot list its terminals keeps every row running, as before it could.
            .catch(() => undefined);
    }

    /* The process and item ids of every background terminal Codex still runs for this thread. */
    private async liveTerminals(transport: CodexTransport): Promise<Set<string>> {
        const live = new Set<string>();
        let cursor: string | null = null;

        for (let page = 0; page < LIVE_TERMINAL_PAGES; page++) {
            const result = await transport.request('thread/backgroundTerminals/list', { threadId: this.threadId, cursor });
            const terminals = isRecord(result) && Array.isArray(result.data) ? result.data : [];

            for (const terminal of terminals) {
                if (isRecord(terminal)) {
                    for (const id of [terminal.processId, terminal.itemId]) {
                        if (typeof id === 'string') {
                            live.add(id);
                        }
                    }
                }
            }

            cursor = isRecord(result) && typeof result.nextCursor === 'string' ? result.nextCursor : null;

            if (cursor === null) {
                return live;
            }
        }

        throw new Error('Codex listed more background terminals than a turn leaves behind');
    }

    /* Not a turn: a name Codex refuses is not something the person has to hear about. */
    setTitle(title: string): void {
        if (!this.transport || this.threadId === '') {
            return;
        }

        void this.transport.request('thread/name/set', { threadId: this.threadId, name: title }).catch(() => undefined);
    }

    /* Codex keeps its own skill index, so the running app-server is the authority on what it will run. */
    async listSkills(): Promise<ChatSkill[]> {
        const transport = this.transport;

        if (!transport) {
            return [];
        }

        return parseSkillsList(await transport.request('skills/list', { cwds: [this.launch.cwd] }));
    }

    listThreadItems(params: { threadId: string; cursor?: string; limit: number; sortDirection: 'asc' | 'desc' }): Promise<unknown> {
        const transport = this.transport;

        if (!transport) {
            return Promise.reject(new Error('Codex is not running'));
        }

        return transport.request('thread/items/list', params);
    }

    interrupt(): void {
        const transport = this.transport;
        const turnId = this.protocol.turnId;

        if (!transport) {
            return;
        }

        if (this.goalCommand !== null) {
            this.goalCommand.stopped = true;
        }

        // As Codex's own TUI does: paused first, so no goal turn opens after the one this stops.
        if (this.goalNow?.status === 'active') {
            void transport.request('thread/goal/set', { threadId: this.threadId, status: 'paused', origin: 'user' }).catch(() => undefined);
        }

        if (!turnId) {
            this.interruptOwed = this.turnUnnamed;

            // A child request can open a host turn after the root's native turn already ended.
            if (!this.turnUnnamed) {
                this.emit({ type: 'turn.done', state: 'aborted', costUsd: 0 });
            }

            return;
        }

        void transport.request('turn/interrupt', { threadId: this.threadId, turnId }).catch((error: unknown) => {
            this.logRefusedStop(transport, 'the turn', error);
        });
    }

    stopTask(taskId: string): void {
        const transport = this.transport;

        if (!transport) {
            return;
        }

        void transport.request('thread/backgroundTerminals/terminate', { threadId: this.threadId, processId: taskId }).catch((error: unknown) => {
            this.logRefusedStop(transport, `background terminal ${taskId}`, error);
        });
    }

    /* Only logged, since Codex also refuses to stop what already ended. A transport that closed meanwhile reports its own exit. */
    private logRefusedStop(transport: CodexTransport, what: string, error: unknown): void {
        if (this.transport === transport) {
            console.warn(`Codex did not stop ${what}:`, errorText(error));
        }
    }

    stopSubagents(threadIds?: readonly string[]): readonly string[] {
        const transport = this.transport;

        if (!transport) {
            return [];
        }

        const running = [...this.protocol.subagentTurns].filter(([threadId]) => threadIds === undefined || threadIds.includes(threadId));

        for (const [threadId, turnId] of running) {
            void transport.request('turn/interrupt', { threadId, turnId }).catch((error: unknown) => {
                console.warn(`Codex did not stop the turn of subagent ${threadId}:`, errorText(error));

                // A turn that ended meanwhile has nothing to interrupt, and the subagent does nothing more.
                if (this.protocol.subagentTurns.get(threadId) === turnId) {
                    this.emit({ type: 'stop.refused', taskId: threadId, message: errorText(error) });
                }
            });
        }

        return running.map(([threadId]) => threadId);
    }

    respondApproval(requestId: string, decision: ApprovalDecision): boolean {
        if (!this.transport) {
            return false;
        }

        const answer = this.protocol.approvalDecision(requestId, decision);

        if (!answer) {
            return false;
        }

        return this.respond(requestId, answer.rpcId, answer.result);
    }

    respondQuestion(requestId: string, answers: Record<string, string>, outputSchema?: ChatOutputSchema): boolean {
        if (!this.transport) {
            return false;
        }

        const answer = this.protocol.questionAnswer(requestId, answers);

        if (!answer) {
            return false;
        }

        if (answer.kind === 'respond') {
            return this.respond(requestId, answer.rpcId, answer.result);
        }

        void this.sendAnswer(answer.text, outputSchema);

        return true;
    }

    /* An answer as plain text: into the turn that runs, or as a turn of its own where the one that asked has ended. */
    private async sendAnswer(text: string, outputSchema: ChatOutputSchema | undefined): Promise<void> {
        // A turn asked for but not named yet takes the answer too; a second one beside it would swap their prompts and schemas.
        // One that is stopped or fails before it has a name takes the answer with it, as a running one does.
        if (!this.protocol.turnId && this.turnUnnamed && !(await this.turnNamed())) {
            return;
        }

        const turnId = this.protocol.turnId;

        if (turnId) {
            this.request('turn/steer', { threadId: this.threadId, expectedTurnId: turnId, input: textInput(text) });
        } else {
            this.startTurn(textInput(text), undefined, outputSchema);
        }
    }

    /* Waits for the name of the turn asked for, false when it ends or is stopped without one. */
    private turnNamed(): Promise<boolean> {
        return new Promise((resolve) => this.unnamedSteers.add(resolve));
    }

    dismissRequest(requestId: string): boolean {
        const answer = this.protocol.dismissQuestionAnswer(requestId);

        return answer?.kind === 'respond' ? this.respond(requestId, answer.rpcId, answer.result) : this.protocol.dismissQuestion(requestId);
    }

    declineRequest(requestId: string, _message: string): boolean {
        if (this.protocol.dismissQuestion(requestId)) {
            return true;
        }

        const answer = this.protocol.declineRequest(requestId);

        if (!this.transport || !answer) {
            return false;
        }

        return this.respond(requestId, answer.rpcId, answer.result);
    }

    /*
     * Effort and the service tier change in the running app-server. Effort goes out with every `turn/start`; a goal turn
     * Codex opens itself takes the thread's settings, so the tier goes to the thread as well. Anything else, an older
     * Codex and one that refuses the request need a new process.
     */
    async reconfigure(change: BackendChange): Promise<boolean> {
        const transport = this.transport;
        const from = this.selection;
        const to = change.selection;

        if (transport === null || this.threadId === '' || change.runtimeMode !== this.launch.runtimeMode || from.model !== to.model) {
            return false;
        }

        const rest = ({ effort: _effort, serviceTier: _serviceTier, ...options }: ModelSelection['options']) => JSON.stringify(options);

        if (rest(from.options) !== rest(to.options)) {
            return false;
        }

        const tier = codexServiceTier(to);

        if (tier !== codexServiceTier(from)) {
            if (!codexFrom0166(this.version)) {
                return false;
            }

            try {
                // `default` is what Codex 0.166.0 reports for a thread started without a tier.
                await transport.request('thread/settings/update', { threadId: this.threadId, serviceTier: tier ?? 'default' });
            } catch {
                return false;
            }
        }

        if (this.transport !== transport) {
            return false;
        }

        this.selection = to;

        return true;
    }

    stop(): void {
        this.transport?.stop();
    }

    dispose(): Promise<void> {
        const transport = this.transport;
        this.transport = null;
        this.dropSteers();
        this.releaseUnnamedSteers(false);

        return Promise.all([transport?.dispose(), this.ordered]).then(() => undefined);
    }

    /* A request whose failure the person has to hear about, since it is the turn that cannot go on. */
    private request(method: string, params: unknown, accepted?: () => void): void {
        const transport = this.transport;

        if (!transport) {
            this.emit({ type: 'failed', message: 'Codex is not running' });

            return;
        }

        void transport
            .request(method, params)
            .then(() => {
                if (this.transport === transport) {
                    accepted?.();
                }
            })
            .catch((error: unknown) => {
                if (this.transport === transport) {
                    this.emit({ type: 'failed', message: errorText(error) });
                }
            });
    }

    private handleFrame(transport: CodexTransport, frame: CodexFrame): void {
        if (this.transport !== transport) {
            return;
        }

        this.settleSteers(frame);
        const events = this.protocol.handle(frame);
        const replies = this.protocol.takeReplies();

        for (const reply of replies) {
            transport.respond(reply.rpcId, reply.result);
        }

        // A server request the protocol did not take still needs an answer, or Codex waits forever.
        if (frame.id !== undefined && events.length === 0 && replies.length === 0 && (typeof frame.id === 'number' || typeof frame.id === 'string')) {
            transport.respondError(frame.id, -32601, `${this.client.title} does not handle ${String(frame.method)}`);
        }

        const nativeTurnId = frame.method === 'turn/started' && isRecord(frame.params) && frame.params.threadId === this.threadId ? this.protocol.turnId : null;

        if (nativeTurnId !== null) {
            if (!this.turnUnnamed) {
                this.selfTurnId = nativeTurnId;
            } else if (this.asked !== null) {
                this.askedRunning = { ...this.asked, turnId: nativeTurnId };

                // The turn of a late answer is no prompt's either, so a prompt that waits for it goes out at its end.
                if (this.asked.promptId === null) {
                    this.selfTurnId = nativeTurnId;
                }
            }

            this.acceptPrompt(this.asked?.promptId ?? undefined);
        }

        for (const told of events) {
            const event = this.withSchema(told);

            if (event.type === 'turn.done' && this.selfTurnId !== null && event.native?.turnId === this.selfTurnId) {
                const held = this.heldPrompt;
                this.selfTurnId = null;

                // The chat already opened the held prompt's turn, so the goal turn's work stays in it and only its own answer ends it.
                if (held !== null && event.state === 'done') {
                    this.heldPrompt = null;
                    this.startTurn(held.nativeInput, held.promptId, held.outputSchema);

                    continue;
                }

                // A goal turn that was stopped or failed takes the held prompt with it, so a Stop sends nothing after it.
                if (held !== null) {
                    this.dropHeldPrompt();
                    this.emit({ ...event, ...(held.promptId === undefined ? {} : { promptId: held.promptId }) });

                    continue;
                }
            }

            if (event.type === 'turn.done' && event.state === 'done' && event.native?.turnId !== undefined) {
                this.suggestNext(transport, event.native.turnId);
            }

            if (event.type === 'turn.done' && this.askedRunning !== null && event.native?.turnId === this.askedRunning.turnId) {
                const { promptId } = this.askedRunning;
                this.askedRunning = null;
                this.emit({ ...event, ...(promptId === null ? {} : { promptId }) });
            } else {
                this.emit(event);
            }
        }

        if (this.protocol.runsTerminals && events.some((event) => event.type === 'turn.done')) {
            this.settleGoneTerminals(transport);
        }

        if (this.turnUnnamed && nativeTurnId !== null) {
            this.turnUnnamed = false;
            this.releaseUnnamedSteers(!this.interruptOwed);

            if (this.interruptOwed) {
                this.interruptOwed = false;
                this.interrupt();
            }
        }
    }

    /*
     * What a turn that was asked for in a schema says of it: the schema as it starts, since the chat may not have opened
     * that turn, and the answer as it ends. Codex has no field for the answer: the turn's final message is that JSON.
     */
    private withSchema(event: BackendEvent): BackendEvent {
        const { turnId, outputSchema } = this.askedRunning ?? {};

        if (outputSchema === undefined) {
            return event;
        }

        if (event.type === 'turn.started' && this.protocol.turnId === turnId) {
            return { ...event, outputSchema };
        }

        if (event.type !== 'turn.done' || event.native?.turnId !== turnId) {
            return event;
        }

        const answer = event.state === 'done' ? jsonAnswer(this.protocol.turnAnswer ?? '') : undefined;

        return answer === undefined ? event : { ...event, answer };
    }

    /* A steer is taken once Codex echoes its id on a user message of this thread; a turn that ends first left it out. */
    private settleSteers(frame: CodexFrame): void {
        if (this.unechoedSteers.size === 0 || !isRecord(frame.params) || frame.params.threadId !== this.threadId) {
            return;
        }

        const item = frame.params.item;

        if ((frame.method === 'item/started' || frame.method === 'item/completed') && isRecord(item) && item.type === 'userMessage') {
            const clientId = typeof item.clientId === 'string' ? item.clientId : null;
            const resolve = clientId === null ? undefined : this.unechoedSteers.get(clientId);

            if (clientId !== null && resolve !== undefined) {
                this.unechoedSteers.delete(clientId);
                resolve(true);
            }
        } else if (frame.method === 'turn/completed') {
            this.dropSteers();
        }
    }

    private dropSteers(): void {
        for (const resolve of this.unechoedSteers.values()) {
            resolve(false);
        }

        this.unechoedSteers.clear();
    }

    private releaseUnnamedSteers(named: boolean): void {
        for (const resolve of this.unnamedSteers) {
            resolve(named);
        }

        this.unnamedSteers.clear();
    }

    private handleExit(transport: CodexTransport, exitCode: number | null, stderr: string | null, signal: string | null): void {
        if (this.transport !== transport) {
            return;
        }

        this.dropSteers();
        this.transport = null;
        this.protocol.forgetPending();

        if (this.resuming) {
            return;
        }

        this.emit({ type: 'exit', exitCode, ...(stderr === null ? {} : { stderr }), ...(signal === null ? {} : { signal }) });
    }

    private emit(event: BackendEvent): void {
        if (event.type === 'goal') {
            this.goalNow = event.goal;
        }

        // An older autonomous turn can finish while the next prompt still waits for its own turn/started.
        if ((event.type === 'turn.done' && (!this.turnUnnamed || event.promptId !== undefined)) || event.type === 'failed' || event.type === 'exit') {
            this.turnUnnamed = false;
            this.releaseUnnamedSteers(false);
            this.interruptOwed = false;
            this.asked = null;
            this.askedRunning = null;
            this.selfTurnId = null;
            this.dropHeldPrompt();
        }

        const resetUnknown = event.type === 'turn.done' && event.limit?.kind === 'usage' && event.limit.resetsAt === undefined;

        if (event.type === 'image.generated' || resetUnknown || this.ordered !== null) {
            const pending = (this.ordered ?? Promise.resolve()).then(async () => {
                try {
                    if (event.type === 'image.generated') {
                        await this.storeImage(event);
                    } else if (resetUnknown && event.type === 'turn.done') {
                        this.host.onEvent(await this.withReset(event));
                    } else {
                        this.host.onEvent(event);
                    }
                } catch (error) {
                    // A host that cannot take the failure either would be told of that one again, without end.
                    if (event.type === 'failed') {
                        console.error('Reporting a Codex failure failed:', errorText(error));
                    } else {
                        this.fail(error);
                    }
                }
            });

            this.ordered = pending;

            void pending.finally(() => {
                if (this.ordered === pending) {
                    this.ordered = null;
                }
            });

            return;
        }

        this.host.onEvent(event);
    }

    /*
     * A usage limit on a first request can come without any window update to say when it lifts. The time its text
     * names comes first, then the plan is read once before the turn ends; an update that arrives meanwhile wins.
     */
    private async withReset(event: Extract<BackendEvent, { type: 'turn.done' }>): Promise<BackendEvent> {
        const failedAt = (this.launch.clock ?? systemClock).now();
        const textReset = event.error === undefined ? null : codexTextResetAt(event.error, failedAt, codexTimeZone(this.launch.env.TZ));

        if (textReset !== null) {
            return { ...event, limit: { ...event.limit, kind: 'usage', resetsAt: this.protocol.spentResetsAt ?? textReset } };
        }

        let readReset: number | null = null;

        try {
            const answer = await withTimeout(
                this.transport?.request('account/rateLimits/read', undefined) ?? Promise.reject(new Error('Codex is gone')),
                CODEX_READ_TIMEOUT_MS,
                'Codex did not answer in time'
            );

            const reading = readCodexLimitsAnswer(answer);
            readReset = reading === null ? null : spentUntil(reading.windows);
        } catch {
            // Without a reset the limit still ends the turn; resuming is then left to a person.
        }

        const resetsAt = this.protocol.spentResetsAt ?? readReset;

        return resetsAt === null ? event : { ...event, limit: { ...event.limit, kind: 'usage', resetsAt } };
    }

    private async storeImage(event: Extract<BackendEvent, { type: 'image.generated' }>): Promise<void> {
        const input = { revisedPrompt: event.revisedPrompt, transparentBackground: event.transparentBackground };
        let attachment;

        try {
            if (!this.launch.saveGeneratedImage) {
                throw new Error('This machine cannot save generated images');
            }

            attachment = await this.launch.saveGeneratedImage(event.ref, event.upload);
        } catch (error) {
            this.host.onEvent({ type: 'tool.started', ref: event.ref, name: 'ImageGeneration', input, parentRef: null });
            this.host.onEvent({ type: 'tool.done', ref: event.ref, output: errorText(error), state: 'error' });

            return;
        }

        this.host.onEvent({
            type: 'tool.started',
            ref: event.ref,
            name: 'ImageGeneration',
            input: {
                ...input,
                attachment: {
                    ...attachment,
                    ...(event.width === undefined ? {} : { width: event.width }),
                    ...(event.height === undefined ? {} : { height: event.height })
                }
            },
            parentRef: null
        });

        this.host.onEvent({ type: 'tool.done', ref: event.ref, output: null, state: 'done' });
    }
}
