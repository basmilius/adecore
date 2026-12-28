import { sessionIdOf } from './acp-protocol.ts';
import { acpInitialize, type AcpClientName } from './acp-versions.ts';
import { JsonRpcError, JsonRpcTransport, refuseRequest } from './json-rpc-transport.ts';
import type { ThreadProcess } from './threads.ts';

// What `initialize` and the fork may take together; an agent that copies a long session writes it to disk first.
const FORK_TIMEOUT_MS = 60_000;

interface AcpSessionFork {
    sessionId: string;
    // The folder the copy works in, which may be another one than the original's.
    cwd: string;
    folders?: readonly string[];
}

/* What a provider whose agent keeps its sessions itself can do with one while no chat runs it. */
export interface ProviderSessions {
    /*
     * Copies a whole session into a new one and answers its id, or null where the agent has no `session/fork` or
     * refuses this one. The agent keeps the copy; the chat that goes on in it resumes it like any session.
     */
    fork(process: ThreadProcess, fork: AcpSessionFork): Promise<string | null>;
}

/*
 * Asks an ACP agent for a copy of one of its sessions, in a process of its own that ends once the agent answered.
 * The copy gets no MCP servers here: the chat that resumes it names its own.
 */
export async function forkAcpSession(process: ThreadProcess, agent: { name: string; client: AcpClientName }, fork: AcpSessionFork): Promise<string | null> {
    const transport = new JsonRpcTransport({
        command: process.command,
        cwd: process.cwd,
        env: process.env,
        ...(process.spawn ? { spawn: process.spawn } : {}),
        label: agent.name,
        errorName: 'AcpRpcError',
        requestTimeoutMs: FORK_TIMEOUT_MS,
        versionField: true,
        onFrame: (frame) => refuseRequest(transport, frame),
        onExit: () => undefined
    });

    try {
        const { capabilities } = await acpInitialize(transport, agent.name, agent.client);

        if (!capabilities.forkSession) {
            return null;
        }

        const folders = fork.folders ?? [];

        const result = await transport.request('session/fork', {
            sessionId: fork.sessionId,
            cwd: fork.cwd,
            mcpServers: [],
            ...(folders.length > 0 && capabilities.additionalDirectories ? { additionalDirectories: folders } : {})
        });

        return sessionIdOf(result);
    } catch (error) {
        // A refusal says the agent will not copy this session, which leaves the conversation to go along as text.
        if (error instanceof JsonRpcError) {
            return null;
        }

        throw error;
    } finally {
        await transport.dispose();
    }
}
