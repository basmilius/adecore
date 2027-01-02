import { processGroupAlive, type SpawnChatProcess } from '../chat-process.ts';
import { systemClock, type Clock } from '../clock.ts';
import { JsonRpcTransport, type JsonRpcFrame } from './json-rpc-transport.ts';

export type CodexFrame = JsonRpcFrame;

/* How the host names itself in the `initialize` every app-server is opened with. */
export interface CodexClientInfo {
    name: string;
    title: string;
    version: string;
}

export const DEFAULT_CODEX_CLIENT: CodexClientInfo = { name: 'agents', title: 'Agents', version: '0.1.0' };

interface CodexTransportOptions {
    command: string[];
    cwd: string;
    env: Record<string, string>;
    spawn?: SpawnChatProcess;
    onFrame(frame: CodexFrame): void;
    onError?(error: Error): void;
    onExit(exitCode: number | null, stderr: string | null, signal: string | null): void;
}

// The app-server answers every request it takes at once and does the work in notifications, so a silent one is stuck.
const REQUEST_TIMEOUT_MS = 60_000;
// How long what an app-server started may finish after its input closed.
const GROUP_DRAIN_MS = 10_000;
const GROUP_POLL_MS = 250;

export interface CodexDrainSeams {
    clock?: Clock;
    groupAlive?: (pid: number) => boolean;
}

/* One `codex app-server` process. Its frames leave out the `jsonrpc` field, and an error it answers with is named `CodexRpcError`. */
export class CodexTransport extends JsonRpcTransport {
    constructor(options: CodexTransportOptions) {
        super({ ...options, label: 'Codex', errorName: 'CodexRpcError', requestTimeoutMs: REQUEST_TIMEOUT_MS });
    }

    /*
     * Ends an app-server opened for one question. `initialize` starts a sync of the plugin marketplaces in its group,
     * `git` over ssh among it; a signal halfway through an ssh agent's request makes the agent ask the person about an
     * unknown app. So the group gets `GROUP_DRAIN_MS` to empty after the input closed, and a signal only past that.
     * Windows has no group to look at, so there the app-server itself is what may outlast the bound.
     */
    async drain({ clock = systemClock, groupAlive = (pid) => this.alive || processGroupAlive(pid) }: CodexDrainSeams = {}): Promise<void> {
        this.end();
        const until = clock.now() + GROUP_DRAIN_MS;

        while (groupAlive(this.pid)) {
            if (clock.now() >= until) {
                this.kill();

                return;
            }

            await new Promise<void>((resolve) => {
                clock.setTimeout(resolve, GROUP_POLL_MS);
            });
        }
    }
}
