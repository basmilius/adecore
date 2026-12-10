import type { AcpAuthMethod } from './acp-protocol.ts';

/* The agent a sign-in line starts: its own command, what it always runs with, and the shell the line is typed into. */
export interface AcpSignInAgent {
    command: readonly string[];
    env?: Readonly<Record<string, string>>;
    windows: boolean;
}

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;
// A backslash is a path separator there, not an escape.
const PLAIN_WINDOWS = /^[A-Za-z0-9_@%+=:,./\\-]+$/;

/* One word of a shell line. A Windows shell quotes in a way of its own per shell, so a word that needs it has no line there. */
function word(value: string, windows: boolean): string | null {
    if ((windows ? PLAIN_WINDOWS : PLAIN).test(value)) {
        return value;
    }

    return windows ? null : `'${value.replaceAll("'", "'\\''")}'`;
}

/*
 * The line a person's shell runs to sign the agent in, from the first terminal sign-in the agent lists; null for an
 * agent that lists none. A method without a command of its own adds its arguments to the agent's command, as agy's
 * `--login` follows `agy acp`. A key in the environment is no sign-in a terminal runs, so `env_var` never counts.
 */
export function terminalSignIn(agent: AcpSignInAgent, methods: readonly AcpAuthMethod[]): string | null {
    const method = methods.find((entry) => entry.terminal !== null);

    if (method === undefined || method.terminal === null) {
        return null;
    }

    const env = Object.entries({ ...agent.env, ...method.terminal.env });

    // Setting a variable for one command reads differently in every Windows shell.
    if (agent.windows && env.length > 0) {
        return null;
    }

    const command = method.terminal.command === null ? [...agent.command, ...method.terminal.args] : [method.terminal.command, ...method.terminal.args];
    const words = [
        ...env.map(([name, value]) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `${name}=${word(value, false)}` : null)),
        ...command.map((part) => word(part, agent.windows))
    ];

    return words.every((entry) => entry !== null) ? words.join(' ') : null;
}

/*
 * The method `authenticate` names for an agent the host set none for: the only one it lists, where the agent runs that
 * sign-in itself. An agent with a choice of methods leaves the choice to a person, and a key is never the host's to give.
 */
export function soleAgentSignIn(methods: readonly AcpAuthMethod[]): string | null {
    const [method, ...others] = methods;

    return method !== undefined && others.length === 0 && method.type === 'agent' ? method.id : null;
}
