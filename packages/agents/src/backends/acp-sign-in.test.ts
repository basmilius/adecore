import { expect, test } from 'bun:test';
import { parseInitialize } from './acp-protocol.ts';
import { soleAgentSignIn, terminalSignIn } from './acp-sign-in.ts';

function listed(methods: unknown[]) {
    return parseInitialize({ protocolVersion: 1, authMethods: methods }).auth;
}

const agent = { command: ['/opt/agents/example', 'acp'], windows: false };

test('a typed terminal sign-in runs the agent itself with the arguments the method adds', () => {
    const methods = listed([
        { id: 'oauth', name: 'Sign in with a browser' },
        { id: 'terminal-login', name: 'Terminal login', type: 'terminal', args: ['--login'] }
    ]);

    expect(terminalSignIn(agent, methods)).toBe('/opt/agents/example acp --login');
});

test('a terminal sign-in with a command of its own runs that command', () => {
    const methods = listed([
        { id: 'example-login', name: 'Log in', _meta: { 'terminal-auth': { command: 'example', args: ['login'], label: 'Example login' } } }
    ]);

    expect(terminalSignIn(agent, methods)).toBe('example login');
});

test('the line sets what the agent runs with and what the sign-in adds, in either way an agent writes it', () => {
    const record = listed([{ id: 'terminal', name: 'Log in', type: 'terminal', args: ['login'], env: { MODE: 'device code' } }]);
    const list = listed([{ id: 'terminal', name: 'Log in', type: 'terminal', args: ['login'], env: [{ name: 'MODE', value: 'device code' }] }]);
    const withEnv = { ...agent, env: { EXAMPLE_CONFIG: '/opt/agents/config' } };

    expect(terminalSignIn(withEnv, record)).toBe("EXAMPLE_CONFIG=/opt/agents/config MODE='device code' /opt/agents/example acp login");
    expect(terminalSignIn(withEnv, list)).toBe(terminalSignIn(withEnv, record));
});

test('a word a shell would split or expand is quoted', () => {
    const methods = listed([{ id: 'terminal', name: 'Log in', type: 'terminal', args: ["--as=it's me", '$HOME'] }]);

    expect(terminalSignIn({ command: ['/Users/some one/agent'], windows: false }, methods)).toBe("'/Users/some one/agent' '--as=it'\\''s me' '$HOME'");
});

test('a key in the environment or a sign-in the agent runs itself is no line for a terminal', () => {
    const methods = listed([
        { id: 'key', name: 'API key', type: 'env_var', vars: [{ name: 'EXAMPLE_API_KEY' }] },
        { id: 'oauth', name: 'Sign in with a browser', type: 'agent' }
    ]);

    expect(terminalSignIn(agent, methods)).toBeNull();
});

test('on Windows a path keeps its backslashes, and a line that needs quoting or a variable is not offered', () => {
    const methods = listed([{ id: 'terminal', name: 'Log in', type: 'terminal', args: ['--login'] }]);

    expect(terminalSignIn({ command: ['C:\\agents\\example.exe'], windows: true }, methods)).toBe('C:\\agents\\example.exe --login');
    expect(terminalSignIn({ command: ['C:\\my agents\\example.exe'], windows: true }, methods)).toBeNull();
    expect(terminalSignIn({ command: ['C:\\agents\\example.exe'], env: { MODE: 'x' }, windows: true }, methods)).toBeNull();
});

test('only a single sign-in the agent runs itself is taken without a person choosing', () => {
    expect(soleAgentSignIn(listed([{ id: 'oauth', name: 'Sign in' }]))).toBe('oauth');
    expect(soleAgentSignIn(listed([{ id: 'key', name: 'API key', type: 'env_var' }]))).toBeNull();
    expect(soleAgentSignIn(listed([{ id: 'terminal', name: 'Log in', type: 'terminal', args: [] }]))).toBeNull();
    expect(
        soleAgentSignIn(
            listed([
                { id: 'personal', name: 'Personal' },
                { id: 'business', name: 'Business' }
            ])
        )
    ).toBeNull();
    expect(soleAgentSignIn([])).toBeNull();
});
