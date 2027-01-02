import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { providerFor } from '../../testing/providers.ts';
import {
    accountEnv,
    accountFolder,
    accountProblem,
    canContinue,
    cliFolder,
    defaultFolder,
    readAccount,
    withDefaults,
    type AccountProviders
} from './accounts.ts';

// Windows reads the home from USERPROFILE and joins with backslashes.
const HOME = process.platform === 'win32' ? 'C:\\Users\\bas' : '/home/bas';

const env = {
    HOME,
    USERPROFILE: HOME,
    PATH: '/bin',
    ANTHROPIC_API_KEY: 'sk-ant',
    CLAUDE_CODE_OAUTH_TOKEN: 'oat',
    OPENAI_API_KEY: 'sk-oai',
    CODEX_API_KEY: 'ck'
};

const KINDS = ['claude', 'codex', 'gemini', 'copilot', 'apple'];
const providerOf: AccountProviders = { kinds: KINDS, get: providerFor };
const claude = providerFor('claude');
const codex = providerFor('codex');

describe('accountEnv', () => {
    test('leaves the environment of a default account exactly as it was', () => {
        expect(accountEnv('claude', { kind: 'claude' }, claude, env)).toBe(env);
    });

    test('points Claude Code at the folder and drops what would sign it in over that login', () => {
        const next = accountEnv('claude_personal', { kind: 'claude', home: '~/.claude_personal' }, claude, env);
        expect(next.CLAUDE_CONFIG_DIR).toBe(join(HOME, '.claude_personal'));
        expect(next.ANTHROPIC_API_KEY).toBeUndefined();
        expect(next.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(next.HOME).toBe(HOME);
        expect(next.OPENAI_API_KEY).toBe('sk-oai');
        expect(env.ANTHROPIC_API_KEY).toBe('sk-ant');
    });

    test('keeps a trailing slash of a stored folder, since Claude Code finds its login by the exact text', () => {
        const next = accountEnv('claude_personal', { kind: 'claude', home: '~/.claude_personal/' }, claude, env);
        expect(next.CLAUDE_CONFIG_DIR).toBe(join(HOME, '.claude_personal/'));
    });

    test('starts Codex in the shadow home when there is one', () => {
        const next = accountEnv('codex_personal', { kind: 'codex', home: '~/.codex', shadowHome: '~/.codex_personal' }, codex, env);
        expect(next.CODEX_HOME).toBe(join(HOME, '.codex_personal'));
        expect(next.OPENAI_API_KEY).toBeUndefined();
        expect(next.CODEX_API_KEY).toBeUndefined();
        expect(next.ANTHROPIC_API_KEY).toBe('sk-ant');
    });
});

describe('accountFolder', () => {
    test('the default account follows the variable the daemon itself was given', () => {
        expect(accountFolder('claude', { kind: 'claude' }, claude, env)).toBe(join(HOME, '.claude'));
        expect(accountFolder('codex', { kind: 'codex' }, codex, { ...env, CODEX_HOME: '/opt/codex' })).toBe('/opt/codex');
        expect(accountFolder('gemini', { kind: 'gemini' }, providerFor('gemini'), env)).toBe('');
    });
});

describe('cliFolder', () => {
    test('expands a home folder the variable names with a tilde', () => {
        const tilde = { ...env, CODEX_HOME: '~/x' };

        expect(cliFolder(codex, tilde)).toBe(join(HOME, 'x'));
        expect(defaultFolder(codex, tilde)).toBe(join(HOME, 'x'));
        expect(cliFolder(codex, { ...env, CODEX_HOME: '~' })).toBe(HOME);
    });

    test('an empty variable is an unset one', () => {
        expect(cliFolder(codex, { ...env, CODEX_HOME: '' })).toBe(join(HOME, '.codex'));
    });

    test('keeps any other value exactly as the variable gives it', () => {
        expect(cliFolder(codex, { ...env, CODEX_HOME: 'relative/codex' })).toBe('relative/codex');
        expect(cliFolder(codex, { ...env, CODEX_HOME: '/opt/codex/' })).toBe('/opt/codex/');
    });
});

describe('accountProblem', () => {
    test('accepts a default account and a second one with a folder', () => {
        expect(accountProblem('claude', { kind: 'claude', label: 'Work' }, claude, env, KINDS)).toBeNull();
        expect(accountProblem('claude_personal', { kind: 'claude', home: '~/.claude_personal' }, claude, env, KINDS)).toBeNull();
    });

    test('refuses what cannot mean anything', () => {
        expect(accountProblem('claude', { kind: 'claude', home: '~/.other' }, claude, env, KINDS)).not.toBeNull();
        expect(accountProblem('codex', { kind: 'claude', home: '~/.x' }, claude, env, KINDS)).not.toBeNull();
        expect(accountProblem('claude_personal', { kind: 'claude' }, claude, env, KINDS)).not.toBeNull();
        expect(accountProblem('claude_personal', { kind: 'claude', home: 'relative/folder' }, claude, env, KINDS)).not.toBeNull();
        expect(accountProblem('claude_personal', { kind: 'claude', home: '~/.a', shadowHome: '~/.b' }, claude, env, KINDS)).not.toBeNull();
        expect(accountProblem('codex_personal', { kind: 'codex', home: '~/.codex', shadowHome: join(HOME, '.codex') }, codex, env, KINDS)).not.toBeNull();
    });

    test.if(process.platform === 'win32')('accepts a folder written as `~\\folder` on Windows', () => {
        expect(accountProblem('claude_work', { kind: 'claude', home: '~\\.claude_work' }, claude, env, KINDS)).toBeNull();
    });

    test('lets a CLI without a folder variable keep a second account, which is then only unavailable', () => {
        expect(accountProblem('gemini_work', { kind: 'gemini' }, providerFor('gemini'), env, KINDS)).toBeNull();
    });
});

describe('withDefaults', () => {
    test('always holds a default account per CLI, first and in catalog order', () => {
        const accounts = withDefaults({ claude_personal: { kind: 'claude', home: '~/.cp' }, codex: { kind: 'codex', label: 'Work' } }, KINDS);
        expect(Object.keys(accounts)).toEqual(['claude', 'codex', 'gemini', 'copilot', 'apple', 'claude_personal']);
        expect(accounts.codex).toEqual({ kind: 'codex', label: 'Work' });
    });

    test('adds a default only for the CLIs a host offers, a kind of its own included', () => {
        const accounts = withDefaults({ gemini_work: { kind: 'gemini' } }, ['claude', 'grok']);
        expect(Object.keys(accounts)).toEqual(['claude', 'grok', 'gemini_work']);
        expect(accounts.grok).toEqual({ kind: 'grok' });
    });
});

describe('readAccount', () => {
    test('keeps an unknown kind exactly as it was written', () => {
        const raw = { kind: 'cursor', home: '~/.cursor', future: { nested: true } };
        expect(readAccount('cursor_work', raw, providerOf, env)).toBe(raw);
    });

    test('drops an entry that does not parse or does not make sense', () => {
        expect(readAccount('claude_personal', { kind: 'claude', home: 42 }, providerOf, env)).toBeNull();
        expect(readAccount('claude_personal', { kind: 'claude' }, providerOf, env)).toBeNull();
        expect(readAccount('claude', { kind: 'cursor' }, providerOf, env)).toBeNull();
        expect(readAccount('x', 'claude', providerOf, env)).toBeNull();
    });

    test('judges an account of a kind the host added, and keeps one of a kind it does not offer', () => {
        const offered: AccountProviders = { kinds: ['claude', 'grok'], get: providerFor };
        expect(readAccount('grok', { kind: 'grok', label: 'Work' }, offered, env)).toEqual({ kind: 'grok', label: 'Work' });
        expect(readAccount('grok', { kind: 'claude' }, offered, env)).toBeNull();
        const gemini = { kind: 'gemini', label: 'Kept' };
        expect(readAccount('gemini_work', gemini, offered, env)).toBe(gemini);
    });
});

describe('canContinue', () => {
    test('two Codex accounts over one home continue each other, shadow home or not', () => {
        const work = { id: 'codex', account: { kind: 'codex' } };
        const personal = { id: 'codex_personal', account: { kind: 'codex', home: '~/.codex', shadowHome: '~/.codex_personal' } };
        const apart = { id: 'codex_apart', account: { kind: 'codex', home: '~/.codex_apart' } };
        expect(canContinue(work, personal, providerOf, env)).toBe(true);
        expect(canContinue(personal, apart, providerOf, env)).toBe(false);
    });

    test('one folder written with and without a trailing slash is one folder', () => {
        const work = { id: 'codex', account: { kind: 'codex' } };
        const slashed = { id: 'codex_personal', account: { kind: 'codex', home: '~/.codex/' } };
        const created = { id: 'codex_two', account: { kind: 'codex', home: '/opt/codex/' } };
        expect(canContinue(work, slashed, providerOf, env)).toBe(true);
        expect(canContinue(work, created, providerOf, { ...env, CODEX_HOME: '/opt/codex/' })).toBe(true);
        expect(accountProblem('codex_same', { kind: 'codex', home: '~/.codex', shadowHome: '~/.codex/' }, codex, env, KINDS)).toContain('another folder');
    });

    test('two Claude folders never do, and neither do two CLIs', () => {
        const work = { id: 'claude', account: { kind: 'claude' } };
        const personal = { id: 'claude_personal', account: { kind: 'claude', home: '~/.claude_personal' } };
        expect(canContinue(work, personal, providerOf, env)).toBe(false);
        expect(canContinue(work, { id: 'codex', account: { kind: 'codex' } }, providerOf, env)).toBe(false);
        expect(canContinue(personal, personal, providerOf, env)).toBe(true);
    });
});
