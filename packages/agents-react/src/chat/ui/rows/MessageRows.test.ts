import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ChatNoteMessage, ChatThinkingItem, ChatToolItem, ChatUserItem, ProviderCapabilities } from '@adecore/agent-contracts';
import { formatMoment } from '@adecore/ui/format';
import { createInstance } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import type { ChatThreadInfo } from '../../../chat-sink';
import { ChatHostProvider, type ChatHost, type CommandLookSent } from '../../../host/host';
import { ChatScopeContext, type ChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';
import { useProvidersStore } from '../../../state/providers';
import { createMarkdownBlockSplitter, settledBlocksText } from '../markdown-blocks';
import { ReplyContext, UiReplyNavigationContext } from '../reply-context';
import { AssistantRow, NoteRow, ReplyHeader, SentByAgentRow, SentMessageRow, ThinkingRow, UserRow } from './MessageRows';

const scope: ChatScope = {
    id: 'reply-heading-test',
    keyOf: (chatId) => `reply-heading-test/${chatId}`,
    owns: (key) => key.startsWith('reply-heading-test/'),
    transport: {} as ChatScope['transport'],
    chats: {} as ChatScope['chats']
};

let host: Partial<ChatHost> = {};
const i18n = createInstance();

await i18n.init({
    lng: 'en',
    resources: {
        en: {
            'agent-chat': {
                rows: {
                    reply: { agent: 'Agent' },
                    user: { heading: 'You' },
                    thinking: {
                        thoughtFor: 'Thought for {{duration}}',
                        stoppedFor: 'Stopped thinking after {{duration}}',
                        stoppedAfter: 'Stopped after {{duration}}'
                    }
                },
                blocks: { chose: 'Chose “{{label}}”', choseOlder: 'Chose “{{label}}” on the reply of {{time}}' }
            }
        }
    }
});

const item = { id: 'answer', kind: 'assistant' as const, turnId: null, createdAt: 0, text: '', streaming: false };

const capabilities: ProviderCapabilities = {
    chat: true,
    terminal: true,
    hooks: false,
    streamsToolOutput: false,
    diffs: 'none',
    attachments: false,
    mentions: false,
    denyReason: false,
    allowAlways: false,
    asyncQuestions: false,
    compaction: 'none',
    reportsCost: false,
    reportsContextWindow: false,
    reportsThinking: false,
    slashCommands: false
};

function render(context: { provider: ChatThreadInfo['provider']; chatId?: string } | null = null) {
    return renderToStaticMarkup(
        createElement(
            ChatHostProvider,
            { host },
            createElement(
                I18nextProvider,
                { i18n },
                createElement(
                    ChatScopeContext.Provider,
                    { value: scope },
                    createElement(
                        ReplyContext.Provider,
                        { value: context },
                        createElement(AssistantRow, { chatId: 'parent', item }),
                        createElement(ReplyHeader, { chatId: 'parent', at: null })
                    )
                )
            )
        )
    );
}

beforeEach(() => {
    useProvidersStore.getState().setProviders(scope.id, [
        { kind: 'codex', name: 'Codex', installed: true, version: '1', models: [], defaultModel: null, capabilities, resumeCommand: '' },
        { kind: 'claude', name: 'Claude Code', installed: true, version: '1', models: [], defaultModel: null, capabilities, resumeCommand: '' }
    ]);

    const info: ChatThreadInfo = {
        chatId: 'parent',
        provider: 'codex',
        cwd: '/parent',
        agentSessionId: null,
        model: null,
        selection: { model: 'm', options: {} },
        runtimeMode: 'full-access',
        status: 'idle',
        running: false,
        activeTurnId: null,
        slashCommands: [],
        usage: { contextTokens: 0, contextWindow: 0, costUsd: 0, turns: 0 },
        createdAt: 0
    };

    useChats.getState().reset(scope.keyOf('parent'), info, []);
    // Server rendering reads Zustand's initial snapshot instead of the current browser state.
    useProvidersStore.getInitialState().byScope[scope.id] = useProvidersStore.getState().byScope[scope.id]!;
    useChats.getInitialState().byKey[scope.keyOf('parent')] = useChats.getState().byKey[scope.keyOf('parent')]!;
    host = {};
});

afterEach(() => {
    delete useProvidersStore.getInitialState().byScope[scope.id];
    delete useChats.getInitialState().byKey[scope.keyOf('parent')];
    useProvidersStore.getState().forget(scope.id);
    useChats.getState().forget(scope.keyOf('parent'));
});

describe('reply identity in a child conversation', () => {
    test('a Claude child under Codex has its own heading, and returning keeps the root heading', () => {
        expect(render({ provider: 'claude', chatId: 'child' })).toContain('>Claude Code</h3>');
        expect(render()).toContain('>Codex</h3>');
    });

    test('a delegated chat uses its own named author in both heading and header', () => {
        host = { useReplyAuthor: (_scopeId, chatId) => ({ name: chatId === 'child' ? 'Child author' : 'Parent author' }) };
        const child = render({ provider: 'claude', chatId: 'child' });
        expect(child).toContain('>Child author</h3>');
        expect(child).not.toContain('Parent author');
        expect(render()).toContain('>Parent author</h3>');
    });

    test('a native transcript never borrows the root author', () => {
        host = { useReplyAuthor: () => ({ name: 'Parent author' }) };
        const child = render({ provider: 'claude' });
        expect(child).toContain('>Claude Code</h3>');
        expect(child).not.toContain('Parent author');
    });
});

describe('the line over a message that answers a choice', () => {
    const sourceAt = Date.UTC(2026, 9, 9, 11, 52);

    const choice = {
        itemId: 'answer',
        blockId: 'review',
        revision: 'r1',
        choiceId: 'fix-both',
        label: 'Fix both',
        sourceAt,
        older: false,
        at: sourceAt + 60_000
    };

    const message: ChatUserItem = { id: 'message', kind: 'user', turnId: null, createdAt: 0, text: 'Fix the blocking findings in links.ts:148' };

    const renderUser = (item: ChatUserItem, navigation: React.ContextType<typeof UiReplyNavigationContext> = null) =>
        renderToStaticMarkup(
            createElement(
                I18nextProvider,
                { i18n },
                createElement(
                    ChatScopeContext.Provider,
                    { value: scope },
                    createElement(UiReplyNavigationContext.Provider, { value: navigation }, createElement(UserRow, { chatId: 'parent', item }))
                )
            )
        );

    test('navigation makes the choice heading a keyboard accessible button', () => {
        const html = renderUser({ ...message, uiChoice: choice }, { chatId: 'parent', reveal: () => {}, flash: null });
        expect(html).toMatch(/<button[^>]*type="button"[^>]*>.*Chose “Fix both”<\/span><\/button>/);
        expect(renderUser({ ...message, uiChoice: choice })).not.toMatch(/<button[^>]*>.*Chose/);
        expect(html).toContain(message.text);
        expect(renderUser({ ...message, uiChoice: choice }, { chatId: 'other', reveal: () => {}, flash: null })).not.toMatch(/<button[^>]*>.*Chose/);
    });

    test('a typed message has no line', () => {
        expect(renderUser(message)).not.toContain('Chose');
    });

    test('names the label between the heading and the message, and leaves the message as sent', () => {
        const html = renderUser({ ...message, uiChoice: choice });
        const line = html.indexOf('Chose “Fix both”');
        expect(line).toBeGreaterThan(html.indexOf('>You</h3>'));
        expect(line).toBeLessThan(html.indexOf('Fix the blocking findings'));
        expect(html).not.toContain('on the reply of');
        expect(html).not.toMatch(/Fix the blocking findings[^<]*Fix both/);
    });

    test('a choice on an older reply says when that reply was written', () => {
        expect(renderUser({ ...message, uiChoice: { ...choice, older: true } })).toContain(`Chose “Fix both” on the reply of ${formatMoment(sourceAt)}`);
    });
});

describe('the views and nodes a message points at', () => {
    const referables = {
        items: [
            { id: 'view-sketch', name: 'Sketch', kind: 'drawing' as const, group: 'views' as const },
            { id: 'chat-plan', name: 'Planner', kind: 'chat' as const, group: 'views' as const }
        ],
        chatsOnly: false
    };

    const message: ChatUserItem = { id: 'message', kind: 'user', turnId: null, createdAt: 0, text: 'Draw a sun in #Sketch', references: ['view-sketch'] };

    const renderWith = (item: ChatUserItem) =>
        renderToStaticMarkup(
            createElement(
                ChatHostProvider,
                { host: { useReferables: () => referables, openReference: () => {} } },
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(ChatScopeContext.Provider, { value: scope }, createElement(UserRow, { chatId: 'parent', item }))
                )
            )
        );

    test('a reference in the text is a chip that opens it, under the name it has now', () => {
        const html = renderWith(message);
        // The sigil stays for a selection to copy, hidden behind the kind's mark.
        expect(html).toMatch(/<span[^>]*data-chip="reference"[^>]*role="button"[^>]*>.*<span class="sr-only">#<\/span>Sketch<\/span>/);
    });

    test('a chat attached before #, and a view gone since, stand beside the text', () => {
        const html = renderWith({ ...message, text: 'Compare these', chats: ['chat-plan'], references: ['view-gone'] });
        expect(html).toMatch(/<span class="sr-only">#<\/span>Planner<\/span>/);
        expect(html).toContain('references.gone');
        expect(html.indexOf('Planner')).toBeLessThan(html.indexOf('Compare these'));
    });
});

describe('a message another node sent', () => {
    const referables = { items: [{ id: 'chat-lead', name: 'Commander', kind: 'chat' as const, group: 'views' as const }], chatsOnly: false };

    const renderMessage = (message: ChatNoteMessage) =>
        renderToStaticMarkup(
            createElement(
                ChatHostProvider,
                { host: { useReferables: () => referables, openReference: () => {} } },
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(ChatScopeContext.Provider, { value: scope }, createElement(SentMessageRow, { chatId: 'parent', id: 'note-1', message }))
                )
            )
        );

    test('stands under a chip that names and opens its sender', () => {
        const html = renderMessage({ from: 'chat-lead', title: 'Lead', text: 'Pick up RP-42' });
        expect(html).toMatch(/<span[^>]*data-chip="reference"[^>]*role="button"[^>]*>.*<span class="sr-only">#<\/span>Commander<\/span>/);
        expect(html.indexOf('Commander')).toBeLessThan(html.indexOf('Pick up RP-42'));
    });

    test('a sender gone since keeps the name it had', () => {
        const html = renderMessage({ from: 'term-gone', title: 'Build shell', text: 'Green' });
        expect(html).toMatch(/data-chip="gone"[^>]*>.*Build shell<\/span>/);
    });
});

describe('a message this chat sent', () => {
    const referables = { items: [{ id: 'chat-lead', name: 'Commander', kind: 'chat' as const, group: 'views' as const }], chatsOnly: false };
    const call = {
        id: 'call',
        kind: 'tool',
        createdAt: 1,
        turnId: null,
        toolUseId: 'call',
        name: 'Bash',
        input: { command: 'x' },
        output: '',
        state: 'done',
        parentToolUseId: null
    } as ChatToolItem;

    const renderSent = (sent: CommandLookSent) =>
        renderToStaticMarkup(
            createElement(
                ChatHostProvider,
                { host: { useReferables: () => referables, openReference: () => {} } },
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: scope },
                        createElement(SentByAgentRow, { chatId: 'parent', id: 'call', tool: call, sent })
                    )
                )
            )
        );

    test('names where it went above the outlined text, and how it went below', () => {
        const html = renderSent({ to: 'chat-lead', text: 'Pick up RP-42', state: 'delivered' });
        expect(html).toMatch(/data-chip="reference"[^>]*>.*Commander<\/span>/);
        expect(html).toContain('border border-border');
        expect(html.indexOf('Commander')).toBeLessThan(html.indexOf('Pick up RP-42'));
        expect(html.indexOf('Pick up RP-42')).toBeLessThan(html.indexOf('rows.sent.delivered'));
    });

    test('a target gone since keeps the name it had', () => {
        const html = renderSent({ to: 'term-gone', title: 'Build shell', text: 'Green', state: 'waiting' });
        expect(html).toMatch(/data-chip="gone"[^>]*>.*Build shell<\/span>/);
        expect(html).toContain('rows.sent.waiting');
    });

    test('a failed one says why, and reads as not sent', () => {
        const html = renderSent({ to: 'chat-lead', text: 'Hello', state: 'failed', reason: 'That runs no agent' });
        expect(html).toContain('rows.sent.failed · That runs no agent');
        expect(html).toContain('opacity-60');
    });
});

describe('what the host told the agent', () => {
    const renderNote = (saidBy: ChatHost['saidBy']) =>
        renderToStaticMarkup(
            createElement(
                ChatHostProvider,
                { host: saidBy === undefined ? {} : { saidBy } },
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(NoteRow, { id: 'note-1', level: 'info', text: 'Host: you take over.\nFolder: here', said: true })
                )
            )
        );

    test('is said under the name of the host, which the text no longer leads with', () => {
        const html = renderNote({ name: 'Host', mark: createElement('svg', { 'data-mark': '' }) });
        expect(html).toMatch(/<svg data-mark=""><\/svg>Host<\/span>/);
        expect(html).toContain('you take over.');
        expect(html).not.toContain('Host: you');
    });

    test('stays a note for a host that names no one', () => {
        const html = renderNote(undefined);
        expect(html).toContain('Host: you take over.');
    });
});

describe('a thought', () => {
    const thought: ChatThinkingItem = { id: 'thought', kind: 'thinking', turnId: null, createdAt: 1_000, text: '', streaming: false, endedAt: 5_000 };

    const renderThought = (item: ChatThinkingItem) =>
        renderToStaticMarkup(
            createElement(
                ChatHostProvider,
                { host: {} },
                createElement(
                    I18nextProvider,
                    { i18n },
                    createElement(ChatScopeContext.Provider, { value: scope }, createElement(ThinkingRow, { chatId: 'parent', item }))
                )
            )
        );

    test('a finished one says how long it took', () => {
        expect(renderThought(thought)).toContain('Thought for 4s');
        expect(renderThought({ ...thought, text: '**Reading the tests**' })).toMatch(/Reading the tests<\/span>.*>4s<\/span>/);
    });

    test('a cut off one says it stopped, with or without a line to show', () => {
        expect(renderThought({ ...thought, stopped: true })).toContain('Stopped thinking after 4s');
        expect(renderThought({ ...thought, text: '**Reading the tests**', stopped: true })).toMatch(/Reading the tests<\/span>.*>Stopped after 4s<\/span>/);
    });
});

describe('the settled blocks of a reply that grows, read through one splitter as a row does', () => {
    const pieces = [
        'word ',
        'text',
        '\n',
        '\n\n',
        '\r\n',
        '# Head',
        '## Sub\n',
        '**Bold**',
        '**Bold:**\n',
        '- item\n',
        '  cont\n',
        '1. one\n',
        '```ts\n',
        '```\n',
        '~~~\n',
        '| a | b |\n',
        '|---|---|\n',
        '> quote\n',
        '[doc]: https://example.com\n',
        '[doc]',
        '    code\n',
        '<div>\n',
        '---\n',
        '* a\n',
        '#',
        '**'
    ];

    function seeded(seed: number): () => number {
        let state = seed;

        return () => {
            state = (state * 1664525 + 1013904223) >>> 0;

            return state / 0x100000000;
        };
    }

    const fixtures = [
        'First paragraph.\n\nSecond, still',
        '- one\n\n- two\n\nDone',
        'Intro\n\n## Setup\n\nInstall it.\n\nNext',
        'Intro\n\n# Plan\n\n## Setup\n\nInstall it.\n\nNext',
        'Intro\n## Setup\n\nInstall',
        '**Risk by area:**\n\n| a |\n|---|\n\nDone',
        'Intro\n**Setup**\n\nInstall',
        '\n**Setup**\n\nInstall',
        'Intro\n```ts\na\n```\nNext',
        '## Code\n\n```ts\na\n\nb\n```\n\nAfter',
        'First.\r\n\r\n## Heading\r\n\r\nBody.\r\n\r\nTail',
        'First [doc].\n\nSecond.\n\n[doc]: https://example.com'
    ];

    test.each(fixtures)('are those of each prefix read on its own, for %j', (text) => {
        const split = createMarkdownBlockSplitter();

        for (let end = 0; end <= text.length; end++) {
            const prefix = text.slice(0, end);

            expect(settledBlocksText(prefix, split)).toBe(settledBlocksText(prefix));
        }
    });

    test('are those of the text read on its own, however it grew, was cut or was replaced', () => {
        const differing: string[] = [];

        for (let seed = 1; seed <= 300; seed++) {
            const next = seeded(seed);
            const split = createMarkdownBlockSplitter();
            let text = '';

            for (let step = 0; step < 40; step++) {
                const roll = next();
                const piece = pieces[Math.floor(next() * pieces.length)]!;

                if (roll < 0.03) {
                    text = text.slice(0, Math.floor(next() * text.length));
                } else if (roll < 0.05) {
                    text = piece + text;
                } else {
                    text += piece.slice(0, 1 + Math.floor(next() * piece.length));
                }

                if (settledBlocksText(text, split) !== settledBlocksText(text)) {
                    differing.push(`seed ${seed}: ${JSON.stringify(text)}`);
                }
            }
        }

        expect(differing).toEqual([]);
    });
});
