import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderAccountMap } from '@adecore/agent-contracts';
import type { BackendHost } from '../backends/backend.ts';
import { createAntigravityProvider } from '../providers/acp-vendors.ts';
import { createApiChatProvider } from '../providers/api-chat-provider.ts';
import { createClaudeProvider } from '../providers/claude-provider.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { SkillIndex } from '../skills.ts';
import { testAccounts } from '../testing/accounts.ts';
import { claudeProvider, codexProvider } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore, type ChatCoreHooks } from './chat-core.ts';
import { idleProviders, info } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

let root: string;
let home: string;
let core: ChatCore | null;

const providers = idleProviders();

async function open(accounts: ProviderAccountMap, hooks: ChatCoreHooks = {}): Promise<ChatCore> {
    const service = await testAccounts({ home: root, env: { HOME: home, USERPROFILE: home }, accounts, folders: new Set([join(root, 'work')]) });

    core = new ChatCore({
        providers,
        store: new ChatStore(root),
        attachments: new AttachmentStore(root),
        env: { HOME: home, PATH: '/bin' },
        accounts: service,
        skills: new SkillIndex({ home }),
        hooks
    });

    return core;
}

// A second account in a folder of its own, beside the default account; `defaultOn` false turns that one off.
function machine(defaultOn: boolean): ProviderAccountMap {
    const work = { claude_work: { kind: 'claude', label: 'Work', home: join(root, 'work') } };

    return defaultOn ? work : { claude: { kind: 'claude', enabled: false }, ...work };
}

async function refusalOf(work: () => unknown): Promise<unknown> {
    try {
        await work();
    } catch (e) {
        return e;
    }

    return null;
}

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'adecore-core-accounts-'));
    home = join(root, 'home');
    core = null;
});

afterEach(async () => {
    await core?.shutdown();
    await rm(root, { recursive: true, force: true });
});

test('an account goes by the name a person gave it, and the default one without a name by its CLI', async () => {
    const chats = await open({ claude_work: { kind: 'claude', label: 'Work', home: join(root, 'work') } });
    expect([undefined, 'claude', 'claude_work'].map((account) => chats.accountLabel('claude', account))).toEqual(['Claude Code', 'Claude Code', 'Work']);
    await chats.shutdown();

    const named = await open({ claude: { kind: 'claude', label: 'Personal' } });
    expect(named.accountLabel('claude', undefined)).toBe('Personal');
});

describe('the account a chat of ChatCore starts under', () => {
    test('a new chat that names the turned-off default account is refused and never made, whatever the person picked before', async () => {
        const chats = await open(machine(false));
        chats.composerPreferences.set('client', { accounts: { claude: 'claude_work' }, changedAt: 1 });
        const refusal = await refusalOf(() => chats.create({ chatId: 'named', cwd: home, provider: 'claude', account: 'claude' }));
        expect(refusal).toMatchObject({ code: 'account-unavailable', message: expect.stringContaining('it is turned off') });
        expect(await chats.readChat('named')).toBeNull();
    });

    test('a new chat that names no account starts on the default account while nobody put another on top', async () => {
        const chats = await open(machine(true));
        const info = await chats.create({ chatId: 'unnamed', cwd: home, provider: 'claude' });
        expect(info.account).toBeUndefined();
    });

    test('a new chat that names no account starts on the top account that is on, whatever an older client picked', async () => {
        const chats = await open({ claude: { kind: 'claude', order: 1 }, claude_work: { kind: 'claude', label: 'Work', home: join(root, 'work'), order: 0 } });
        chats.composerPreferences.set('client', { accounts: { claude: 'claude' }, changedAt: 1 });
        const info = await chats.create({ chatId: 'ordered', cwd: home, provider: 'claude' });
        expect(info.account).toBe('claude_work');
    });

    test('a new chat that names no account passes over a turned-off default account to the next one', async () => {
        const chats = await open(machine(false));
        const info = await chats.create({ chatId: 'unnamed', cwd: home, provider: 'claude' });
        expect(info.account).toBe('claude_work');
    });

    test('the host can choose the account of a new chat, or refuse it', async () => {
        const refusal = new Error('off in this project');

        const chats = await open(machine(true), {
            openingAccount: (chatId, _kind, named) => {
                if (named === 'claude') {
                    throw refusal;
                }

                return chatId === 'project' ? 'claude_work' : undefined;
            }
        });

        expect((await chats.create({ chatId: 'project', cwd: home, provider: 'claude' })).account).toBe('claude_work');
        expect((await chats.create({ chatId: 'elsewhere', cwd: home, provider: 'claude' })).account).toBeUndefined();
        expect(await refusalOf(() => chats.create({ chatId: 'named', cwd: home, provider: 'claude', account: 'claude' }))).toBe(refusal);
    });

    test('a new chat that names the default account while it is on keeps no id for it', async () => {
        const chats = await open(machine(true));
        const info = await chats.create({ chatId: 'on', cwd: home, provider: 'claude', account: 'claude' });
        expect(info.account).toBeUndefined();
    });

    test('a switch to the turned-off default account is refused', async () => {
        const chats = await open(machine(false));
        await chats.create({ chatId: 'work', cwd: home, provider: 'claude', account: 'claude_work' });
        const refusal = await refusalOf(() => chats.configure({ chatId: 'work', account: 'claude' }));
        expect(refusal).toMatchObject({ code: 'account-unavailable', message: expect.stringContaining('it is turned off') });
        expect((await chats.readChat('work'))?.info.account).toBe('claude_work');
    });

    test('a chat on the default account has nothing to switch to it', async () => {
        const chats = await open(machine(true));
        await chats.create({ chatId: 'default', cwd: home, provider: 'claude' });
        expect(chats.configure({ chatId: 'default', account: 'claude' }).account).toBeUndefined();
    });

    test('a chat whose CLI holds the conversation keeps an account that cannot read it, until a clear starts it over', async () => {
        await new ChatStore(root).write(
            'spoke',
            info({
                chatId: 'spoke',
                account: 'claude_work',
                cwd: home,
                agentSessionId: 'session-1',
                usage: { contextTokens: 0, contextWindow: null, costUsd: 0, turns: 3 }
            }),
            []
        );

        const chats = await open(machine(true));
        await chats.create({ chatId: 'spoke' });
        const refusal = await refusalOf(() => chats.configure({ chatId: 'spoke', account: 'claude' }));
        expect(refusal).toMatchObject({ code: 'account-incompatible' });
        await chats.clear('spoke');
        const switched = chats.configure({ chatId: 'spoke', account: 'claude' });
        expect(switched.account).toBeUndefined();
        expect(switched.usage.turns).toBe(3);
    });
});

describe('where ChatCore reads the transcripts of a chat', () => {
    test('a provider that runs Claude Code in a folder of its own reads them there, and one on another CLI reads none', async () => {
        const apiConfig = join(root, 'api', 'claude-config');

        core = new ChatCore({
            providers: new ProviderRegistry({
                detect: async () => ({ installed: true, version: 'test' }),
                providers: [
                    claudeProvider,
                    { ...createClaudeProvider({ apiKey: { key: () => 'sk-test', configDir: apiConfig } }), kind: 'anthropic-claude-api' },
                    codexProvider
                ]
            }),
            store: new ChatStore(root),
            attachments: new AttachmentStore(root),
            env: { HOME: home, USERPROFILE: home, PATH: '/bin' }
        });

        expect(core.claudeProjectsDirOf({ provider: 'anthropic-claude-api' })).toBe(join(apiConfig, 'projects'));
        expect(core.claudeProjectsDirOf({ provider: 'claude' })).toBe(join(home, '.claude', 'projects'));
        expect(core.claudeProjectsDirOf({ provider: 'codex' })).toBe('');
    });

    test('a chat on an API key takes the title Claude Code gave its session from its own folder', async () => {
        const apiConfig = join(root, 'api', 'claude-config');
        const asked: Array<{ agentSessionId: string; projectsDir: string }> = [];
        let host: BackendHost | null = null;

        const api = {
            ...createClaudeProvider({ apiKey: { key: () => 'sk-test', configDir: apiConfig } }),
            kind: 'anthropic-claude-api'
        };

        core = new ChatCore({
            providers: idleProviders({
                provider: api,
                onLaunch: (_launch, made) => {
                    host = made;
                }
            }),
            store: new ChatStore(root),
            attachments: new AttachmentStore(root),
            env: { HOME: home, PATH: '/bin' },
            claudeTitles: {
                forSession: async (agentSessionId, projectsDir) => {
                    asked.push({ agentSessionId, projectsDir });

                    return 'B-trees in short';
                }
            }
        });

        await core.create({ chatId: 'api', provider: 'anthropic-claude-api', cwd: home });
        await core.send('api', 'Explain a B-tree.');
        host!.onEvent({ type: 'session', agentSessionId: 'session-api', model: null });
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(asked[0]).toEqual({ agentSessionId: 'session-api', projectsDir: join(apiConfig, 'projects') });
        expect(core.get('api')?.info.suggestedTitle).toBe('B-trees in short');
    });
});

describe('where ChatCore finds the skills of a chat', () => {
    async function writeSkill(configDir: string, name: string): Promise<void> {
        await mkdir(join(configDir, 'skills', name), { recursive: true });
        await writeFile(join(configDir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: A skill.\n---\n`);
    }

    async function names(skills: Promise<Array<{ name: string }>>): Promise<string[]> {
        return (await skills).map((skill) => skill.name);
    }

    test('a chat on an extra account lists the skills in its own folder, and one on the default account those in the default folder', async () => {
        const chats = await open(machine(true));
        await writeSkill(join(home, '.claude'), 'at-home');
        await writeSkill(join(root, 'work'), 'at-work');
        await chats.create({ chatId: 'work', cwd: home, provider: 'claude', account: 'claude_work' });
        await chats.create({ chatId: 'default', cwd: home, provider: 'claude' });

        expect(await names(chats.skills('work'))).toEqual(['at-work']);
        expect(await names(chats.skills('default'))).toEqual(['at-home']);
        expect(await names(chats.skillsIn('claude', home, 'claude_work'))).toEqual(['at-work']);
        expect(await names(chats.skillsIn('claude', home))).toEqual(['at-home']);
    });

    test('a provider that runs Claude Code in a folder of its own lists the skills of that folder', async () => {
        const apiConfig = join(root, 'api', 'claude-config');
        await writeSkill(join(home, '.claude'), 'at-home');
        await writeSkill(apiConfig, 'on-the-api');

        core = new ChatCore({
            providers: new ProviderRegistry({
                detect: async () => ({ installed: true, version: 'test' }),
                providers: [
                    claudeProvider,
                    { ...createClaudeProvider({ apiKey: { key: () => 'sk-test', configDir: apiConfig } }), kind: 'anthropic-claude-api' }
                ]
            }),
            store: new ChatStore(root),
            attachments: new AttachmentStore(root),
            env: { HOME: home, USERPROFILE: home, PATH: '/bin' },
            skills: new SkillIndex({ home })
        });

        expect(await names(core.skillsIn('anthropic-claude-api', home))).toEqual(['on-the-api']);
    });

    test('Antigravity lists the skills in the GEMINI_HOME of the host', async () => {
        const gemini = join(root, 'gemini');
        await writeSkill(join(home, '.gemini'), 'at-home');
        await writeSkill(gemini, 'moved');

        core = new ChatCore({
            providers: new ProviderRegistry({ detect: async () => ({ installed: true, version: 'test' }), providers: [createAntigravityProvider()] }),
            store: new ChatStore(root),
            attachments: new AttachmentStore(root),
            env: { HOME: home, USERPROFILE: home, PATH: '/bin', GEMINI_HOME: gemini },
            skills: new SkillIndex({ home })
        });

        expect(await names(core.skillsIn('antigravity', home))).toEqual(['moved']);
    });

    test('a provider whose backend runs no skills lists none, whatever lies in the folders of a CLI', async () => {
        await writeSkill(join(home, '.claude'), 'at-home');

        const provider = createApiChatProvider({
            kind: 'nanogpt',
            name: 'Api',
            version: 'Subscription',
            service: { catalog: claudeProvider.catalog, status: () => ({ configured: true, models: 1 }), onChange: () => () => undefined },
            createBackend: claudeProvider.createBackend
        });

        core = new ChatCore({
            providers: new ProviderRegistry({ detect: async () => ({ installed: true, version: 'test' }), providers: [provider] }),
            store: new ChatStore(root),
            attachments: new AttachmentStore(root),
            env: { HOME: home, USERPROFILE: home, PATH: '/bin' },
            skills: new SkillIndex({ home })
        });

        await core.create({ chatId: 'api', cwd: home, provider: 'nanogpt' });
        expect(await core.skills('api')).toEqual([]);
        expect(await core.skillsIn('nanogpt', home)).toEqual([]);
    });
});
