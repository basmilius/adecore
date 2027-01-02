import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from 'bun:test';
import type {
    ChatQuestionItem,
    ChatQueuedMessage,
    ChatSkill,
    ModelInfo,
    ProviderAccounts,
    ProviderAccountStatus,
    ProviderCapabilities,
    ProviderInfo,
    UsageLimitsProvider,
    UsageLimitsSnapshot
} from '@adecore/agent-contracts';
import { createPage } from '@adecore/editor/testing';
import { Menu } from '@adecore/ui';
import { redo, undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { GitBranch, Server } from 'lucide-react';
import { Activity, act, Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatSendExtras } from '../../chat-client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatActions, type ChatHost, type ChatToast, type ComposerHeaderSlotProps, type ComposerStatusItem } from '../../host/host';
import type { PromptDraft } from '../../host/prompts';
import type { Referables } from '../../host/references';
import { lendLocalStorage } from '../../local-storage.fixture.test';
import { lendGlobals, lendPage } from '../../page-globals.fixture.test';
import { ChatScopeContext, type ChatScope } from '../../scope';
import { useChats } from '../../state/chats';
import { useProviderAccountsStore } from '../../state/provider-accounts';
import { useProvidersStore } from '../../state/providers';
import { useUsageStore } from '../../state/usage';
import { ChatTransportError } from '../../transport';
import { stepEffortFromComposer } from '../composer-effort';
import type { ChatSendAnswer } from '../composer-send';
import { DRAFT_WRITE_DELAY_MS, EMPTY_DRAFT, flushDrafts, listenDrafts, offerDraft, readDraft, setDraft, writeDraft } from '../drafts';
import { uploadKey } from '../image-refs';
import { readChatPreferences, rememberChatPreferences } from '../preferences';
import { closeQueuedEdit } from '../queued-edit';
import { renderTracker } from '../render-harness.fixture.test';
import { forgetReturnedMessages } from '../returned-messages';
import { forgetStashed, reloadStash, useStash, type StashedPrompt } from '../stash';
import { Composer } from './Composer';
import { imagesOf, pillsOf } from './composer/image-field';
import { QuoteTakerContext, type QuoteTaker } from './quote-selection';

const SCOPE_ID = 'composer-test';
const CHAT = 'chat';

const CAPABILITIES: ProviderCapabilities = {
    chat: true,
    terminal: true,
    hooks: true,
    streamsToolOutput: false,
    diffs: 'before-after',
    attachments: true,
    mentions: true,
    denyReason: true,
    allowAlways: true,
    asyncQuestions: false,
    compaction: 'none',
    reportsCost: false,
    reportsContextWindow: false,
    reportsThinking: false,
    slashCommands: true,
    steer: true
};

const MODEL: ModelInfo = { slug: 'model', name: 'Model', legacy: false, isDefault: true, options: [] };

function providerOf(capabilities: Partial<ProviderCapabilities>, model: ModelInfo = MODEL): ProviderInfo {
    return {
        kind: 'claude',
        name: 'Claude Code',
        installed: true,
        version: '2.1.0',
        models: [model],
        defaultModel: 'model',
        capabilities: { ...CAPABILITIES, ...capabilities },
        resumeCommand: 'claude --resume {id}'
    };
}

function infoOf(patch: Partial<ChatThreadInfo> = {}): ChatThreadInfo {
    return {
        chatId: CHAT,
        provider: 'claude',
        cwd: '/project',
        agentSessionId: null,
        model: null,
        selection: { model: 'model', options: {} },
        runtimeMode: 'supervised',
        status: 'idle',
        running: false,
        activeTurnId: null,
        slashCommands: [],
        usage: { turns: 0, contextTokens: 0, contextWindow: 200_000, costUsd: 0 },
        background: [],
        ...patch
    } as ChatThreadInfo;
}

interface Options {
    info?: ChatThreadInfo;
    capabilities?: Partial<ProviderCapabilities>;
    model?: ModelInfo;
    /* More installed chat CLIs beside Claude Code, for the model menu. */
    otherProviders?: Array<{ kind: string; name: string }>;
    host?: Partial<ChatHost>;
    actions?: Partial<ChatActions>;
    skills?: ChatSkill[];
    items?: ChatThreadItem[];
    focused?: boolean;
    disabled?: boolean;
    readOnly?: boolean;
    /* The accounts of the machine and what their plans have left, for the limit bar. */
    accounts?: ProviderAccounts;
    limits?: UsageLimitsSnapshot;
    onSend?: (text: string, extras: ChatSendExtras) => void | Promise<ChatSendAnswer>;
}

interface Modifiers {
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
    code?: string;
    detail?: number;
}

interface Mounted {
    page: ReturnType<typeof createPage>;
    sent: Array<{ text: string; extras: ChatSendExtras }>;
    calls: Array<[string, ...unknown[]]>;
    view(): EditorView;
    type(text: string): Promise<void>;
    caret(at: number): Promise<void>;
    press(key: string, modifiers?: Modifiers): Promise<void>;
    click(element: Element, modifiers?: Modifiers): Promise<void>;
    fire(target: Element, type: string, fields: Record<string, unknown>): Promise<void>;
    byLabel(label: string): HTMLElement | null;
    /* The props a component of this name rendered with, for one whose popup linkedom cannot open; more names look inside the one before. */
    propsOf(...path: string[]): Record<string, unknown> | null;
    /* Draws what a popup would hold under the same host and scope, beside the composer, since linkedom cannot open the popup itself. */
    draw(node: ReactNode): Promise<HTMLElement>;
    text(): string;
    /* Mounts the composer anew. `first` runs in the same step as the unmount, before the composer could draw what it did. */
    remount(first?: () => void | Promise<void>): Promise<void>;
    visibility(visible: boolean): Promise<void>;
    /* Draws the same mounted composer for another chat, the way a view that reuses it would. */
    switchChat(chatId: string): Promise<void>;
    /* The chat moves on under the mounted composer, such as a turn that ends. */
    update(info: ChatThreadInfo, items: ChatThreadItem[]): Promise<void>;
    /* What the buttons on a selection in an answer hand the composer. */
    quote: QuoteTaker;
    /* The chat each send went to, beside `sent`. */
    sentTo: string[];
}

const KEY_CODES: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40 };

/* The one call of a FileReader the composer makes, which Bun does not have. */
class DataUrlReader {
    result: string | null = null;
    error: Error | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    readAsDataURL(file: File): void {
        file.arrayBuffer().then(
            (bytes) => {
                this.result = `data:${file.type};base64,${Buffer.from(bytes).toString('base64')}`;
                this.onload?.();
            },
            (error: Error) => {
                this.error = error;
                this.onerror?.();
            }
        );
    }
}

/* What a browser has and linkedom has not, as far as CodeMirror reaches for it without a layout. */
function withEditorGlobals(page: ReturnType<typeof createPage>): () => void {
    const selection = {
        rangeCount: 0,
        anchorNode: null,
        anchorOffset: 0,
        focusNode: null,
        focusOffset: 0,
        isCollapsed: true,
        removeAllRanges() {},
        addRange() {},
        collapse() {},
        extend() {},
        setBaseAndExtent() {}
    };

    const document = page.document as unknown as Record<string, unknown>;
    document.getSelection = () => selection;
    document.hasFocus = () => false;

    return lendPage(page, {
        getComputedStyle: page.window.getComputedStyle,
        getSelection: () => selection,
        FileReader: globalThis.FileReader ?? DataUrlReader,
        MutationObserver: page.window.MutationObserver,
        // No frame ever comes, so the editor never measures a layout linkedom does not have.
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {}
    });
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
});

async function mount(options: Options = {}): Promise<Mounted> {
    const page = createPage();
    cleanups.push(withEditorGlobals(page));
    const sent: Mounted['sent'] = [];
    const calls: Mounted['calls'] = [];

    const record =
        (name: string) =>
        async (...args: unknown[]): Promise<void> => {
            calls.push([name, ...args]);
        };

    const actions = {
        clear: record('clear'),
        stopTurn: record('stopTurn'),
        unqueue: record('unqueue'),
        sendNow: record('sendNow'),
        compact: record('compact'),
        configure: record('configure'),
        continueOn: record('continueOn'),
        ...options.actions
    } as ChatActions;

    const host: Partial<ChatHost> = { actions, isApplePlatform: () => true, ...options.host };

    const scope = {
        id: SCOPE_ID,
        keyOf: (chatId: string) => `${SCOPE_ID}/${chatId}`,
        owns: (key: string) => key.startsWith(`${SCOPE_ID}/`),
        transport: {
            status: 'open',
            // A read of the plans never answers here: a test that needs them puts them in the store itself.
            request: (method: string) => (method.startsWith('usage.') && options.limits !== undefined ? new Promise(() => {}) : Promise.resolve({})),
            on: () => () => {},
            subscribeStatus: () => () => {}
        },
        chats: { listSkills: async () => options.skills ?? [] }
    } as unknown as ChatScope;

    let info = options.info ?? infoOf();
    const own = providerOf(options.capabilities ?? {}, options.model);

    useProvidersStore
        .getState()
        .setProviders(SCOPE_ID, [own, ...(options.otherProviders ?? []).map(({ kind, name }) => ({ ...own, kind, name, models: [{ ...MODEL, slug: kind }] }))]);

    useChats.getState().reset(scope.keyOf(CHAT), info, options.items ?? []);

    if (options.accounts !== undefined) {
        useProviderAccountsStore.getState().set(SCOPE_ID, options.accounts);
    }

    if (options.limits !== undefined) {
        useUsageStore.getState().setLimits(SCOPE_ID, options.limits);
    }

    const sentTo: string[] = [];
    let chat = CHAT;
    const chats = new Set([CHAT]);
    let taker: QuoteTaker | null = null;

    const registerTaker = (take: QuoteTaker): (() => void) => {
        taker = take;

        return () => (taker = null);
    };

    const elementOf = (chatId: string) => (
        <ChatHostProvider host={host}>
            <ChatScopeContext.Provider value={scope}>
                <QuoteTakerContext.Provider value={registerTaker}>
                    <Composer
                        chatId={chatId}
                        info={{ ...info, chatId }}
                        focused={options.focused ?? false}
                        disabled={options.disabled ?? false}
                        readOnly={options.readOnly ?? false}
                        providerFixed={false}
                        onSend={(text, extras) => {
                            sent.push({ text, extras });
                            sentTo.push(chatId);

                            return options.onSend?.(text, extras);
                        }}
                        onRetarget={async () => undefined}
                    />
                </QuoteTakerContext.Provider>
            </ChatScopeContext.Provider>
        </ChatHostProvider>
    );

    let root = createRoot(page.host);
    const visibility = async (visible: boolean): Promise<void> =>
        act(async () => root.render(<Activity mode={visible ? 'visible' : 'hidden'}>{elementOf(chat)}</Activity>));
    await visibility(true);

    cleanups.push(async () => {
        await act(async () => root.unmount());
        useProvidersStore.getState().forget(SCOPE_ID);
        useProviderAccountsStore.getState().forget(SCOPE_ID);
        useUsageStore.getState().forget(SCOPE_ID);

        for (const drawn of chats) {
            useChats.getState().forget(scope.keyOf(drawn));
            writeDraft(drawn, EMPTY_DRAFT);
            forgetReturnedMessages(scope.keyOf(drawn));
            closeQueuedEdit(scope.keyOf(drawn));
        }
    });

    const view = (): EditorView => EditorView.findFromDOM(page.host.querySelector('.cm-content') as HTMLElement)!;

    const fire = async (target: Element, type: string, fields: Record<string, unknown>): Promise<void> => {
        const event = new page.window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, fields);

        await act(async () => {
            target.dispatchEvent(event);
        });
    };

    return {
        page,
        sent,
        calls,
        sentTo,
        quote: (quotes, itemId) => taker?.(quotes, itemId),
        view,
        visibility,
        switchChat: async (chatId) => {
            chat = chatId;
            chats.add(chatId);
            useChats.getState().reset(scope.keyOf(chatId), { ...info, chatId }, []);
            await visibility(true);
        },
        update: async (next, items) => {
            info = next;
            useChats.getState().reset(scope.keyOf(chat), next, items);
            await visibility(true);
        },
        type: async (text) => {
            await act(async () => {
                const target = view();
                target.dispatch(target.state.replaceSelection(text), { userEvent: 'input.type' });
            });
        },
        caret: async (at) => {
            await act(async () => view().dispatch({ selection: { anchor: at } }));
        },
        press: (key, modifiers = {}) =>
            fire(view().contentDOM, 'keydown', {
                key,
                keyCode: KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0),
                altKey: false,
                shiftKey: false,
                metaKey: false,
                ctrlKey: false,
                isComposing: false,
                ...modifiers
            }),
        click: (target, modifiers = {}) => fire(target, 'click', { button: 0, altKey: false, shiftKey: false, ...modifiers }),
        fire,
        byLabel: (label) => page.host.querySelector(`[aria-label="${label}"]`),
        propsOf: (...path) => renderTracker(page.host).propsOf(...path),
        draw: async (node) => {
            const container = page.document.createElement('div');
            page.document.body.appendChild(container);
            const drawn = createRoot(container);

            await act(async () =>
                drawn.render(
                    <ChatHostProvider host={host}>
                        <ChatScopeContext.Provider value={scope}>{node}</ChatScopeContext.Provider>
                    </ChatHostProvider>
                )
            );

            cleanups.push(async () => {
                await act(async () => drawn.unmount());
                container.remove();
            });

            return container;
        },
        text: () => view().state.doc.toString(),
        remount: async (first) => {
            await act(async () => {
                await first?.();
                root.unmount();
            });

            root = createRoot(page.host);
            await visibility(true);
        }
    };
}

/* Takes every prompt off the shelf, what storage holds included, since a stash adds to that. */
function clearShelf(): void {
    reloadStash();

    for (const { id } of useStash.getState().prompts) {
        forgetStashed(id);
    }
}

/* A shelf that is empty when the test starts and again when it ends. */
function emptyShelf(): void {
    clearShelf();
    cleanups.push(clearShelf);
}

/* Lets a host's answer, or a debounce `ms` long, land. */
async function settle(ms = 0): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

/* Lets an answer reach whoever waits for it, without letting the composer draw. */
async function answered(): Promise<void> {
    for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
    }
}

/* File reads that wait until the test lets each one finish or fail. */
function holdReads(): Array<{ finish(): void; fail(): void }> {
    const readers: Array<{ finish(): void; fail(): void }> = [];

    class HeldReader {
        result: string | null = null;
        error: Error | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;

        readAsDataURL(file: File): void {
            readers.push({
                finish: () => {
                    this.result = `data:${file.type};base64,${btoa('image')}`;
                    this.onload?.();
                },
                fail: () => {
                    this.error = new Error('unreadable');
                    this.onerror?.();
                }
            });
        }
    }

    cleanups.push(lendGlobals({ FileReader: HeldReader }));

    return readers;
}

/* The rows a menu holds, drawn as its open popup would draw them. */
async function menuRows(composer: Mounted, owner: string): Promise<HTMLElement[]> {
    const popup = composer.propsOf(owner, 'MenuPopup') as { children: ReactNode };
    const drawn = await composer.draw(<Menu.Root>{popup.children}</Menu.Root>);

    return [...drawn.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

/* The first element of a component of this name among what a popup was given, for one linkedom cannot open. */
function elementNamed(node: ReactNode, name: string): ReactElement<Record<string, unknown>> | null {
    for (const child of Children.toArray(node)) {
        if (!isValidElement<Record<string, unknown>>(child)) {
            continue;
        }

        if (typeof child.type === 'function' && child.type.name === name) {
            return child;
        }

        const found = elementNamed(child.props.children as ReactNode, name);

        if (found !== null) {
            return found;
        }
    }

    return null;
}

/* Every line under the box, for when a message that waits to be put back stands beside a notice. */
function notices(composer: Mounted): string[] {
    return [...composer.page.host.querySelectorAll('[role="status"] > span, [role="alert"] > span')].map((line) => line.textContent ?? '');
}

describe('sending', () => {
    test('Enter sends the draft with what it carries and empties the box', async () => {
        const composer = await mount();
        await composer.type('Look at this');
        await composer.press('Enter');
        expect(composer.sent).toEqual([{ text: 'Look at this', extras: { delivery: 'queue', mentions: [], skills: [], chats: [], attachments: [] } }]);
        expect(composer.text()).toBe('');
        expect(readDraft(CHAT)).toEqual(EMPTY_DRAFT);
    });

    test('the send button sends, and an empty box sends nothing', async () => {
        const composer = await mount();
        const button = composer.byLabel('Send') as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
        await composer.type('Hello');
        expect(button.disabled).toBe(false);
        await composer.click(button);
        expect(composer.sent.map((entry) => entry.text)).toEqual(['Hello']);
    });

    test('Shift+Enter adds a line instead of sending', async () => {
        const composer = await mount();
        await composer.type('First');
        await composer.press('Enter', { shiftKey: true });
        expect(composer.sent).toEqual([]);
        expect(composer.text()).toBe('First\n');
    });
});

describe('replying per point', () => {
    const NOTICE = '1 point has no answer. Send again to leave it out.';

    const withPoints = async (options: Options = {}, points = ['One', 'Two']): Promise<Mounted> => {
        const composer = await mount(options);
        await act(async () => composer.quote(points, 'reply'));

        return composer;
    };

    test('each answer leaves under its question, with where both stand and the reply they are about', async () => {
        const composer = await withPoints();
        await composer.type('yes');
        await composer.press('Tab');
        await composer.type('no');
        await composer.press('Enter');

        expect(composer.sent).toHaveLength(1);
        const { text, extras } = composer.sent[0]!;
        expect(text).toBe('> One\n\nyes\n\n> Two\n\nno');
        expect(extras.quotes).toEqual([
            { from: 0, to: 5, answer: { from: 7, to: 10 }, source: { kind: 'reply', itemId: 'reply' } },
            { from: 12, to: 17, answer: { from: 19, to: 21 }, source: { kind: 'reply', itemId: 'reply' } }
        ]);
        expect(composer.text()).toBe('');
        expect(readDraft(CHAT)).toEqual(EMPTY_DRAFT);
    });

    test('Shift+Enter twice leaves the answer, and that text is kept apart in the message', async () => {
        const composer = await withPoints({}, ['One']);
        await composer.type('yes');
        await composer.press('Enter', { shiftKey: true });
        await composer.press('Enter', { shiftKey: true });
        await composer.type('And more.');
        await composer.press('Enter');

        expect(composer.sent.map((entry) => entry.text)).toEqual(['> One\n\nyes\n\n---\n\nAnd more.']);
        expect(composer.sent[0]!.extras.quotes).toHaveLength(1);
    });

    test('Enter waits once while a point has no answer, and the next one sends without it', async () => {
        const composer = await withPoints();
        await composer.type('yes');
        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
        expect(notices(composer)).toEqual([NOTICE]);
        await composer.press('Enter');
        expect(composer.sent.map((entry) => entry.text)).toEqual(['> One\n\nyes']);
    });

    test('an edit after the notice makes the next Enter wait again, and Tab goes to the open point', async () => {
        const composer = await withPoints();
        await composer.type('yes');
        await composer.press('Enter');
        await composer.type('!');
        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
        await composer.press('Tab');
        await composer.type('no');
        await composer.press('Enter');
        expect(composer.sent.map((entry) => entry.text)).toEqual(['> One\n\nyes!\n\n> Two\n\nno']);
    });

    test('Command+Enter and a message with one quote never wait', async () => {
        const composer = await withPoints();
        await composer.press('Enter', { metaKey: true });
        await act(async () => composer.quote(['Three'], 'reply'));
        await composer.press('Enter');
        // Nothing but questions still goes, since there is nothing else to send.
        expect(composer.sent.map((entry) => entry.text)).toEqual(['> One\n\n> Two', '> Three']);
    });

    test('a command in an answer expands there and leaves the points alone', async () => {
        const expand = async (args: string): Promise<string> => `Check ${args}`;
        const composer = await withPoints({
            host: { useExpandingCommands: () => [{ name: 'check', hint: '', expand }] }
        });

        await composer.type('/check it');
        await composer.press('Enter');
        await settle();
        expect(composer.sent).toEqual([]);
        expect(composer.text()).toBe('One\nCheck it\nTwo\n');
        await composer.press('Enter', { metaKey: true });
        expect(composer.sent.map((entry) => entry.text)).toEqual(['> One\n\nCheck it']);
    });

    test('a mention in an answer goes along with the message, and the words of a question name nothing', async () => {
        const text = 'See @a.ts\n@b.ts then';
        writeDraft(CHAT, { ...EMPTY_DRAFT, text, mentions: ['a.ts', 'b.ts'], quotes: [{ from: 0, to: 9, answer: { from: 10, to: text.length } }] });
        const composer = await mount();
        await composer.press('Enter');
        expect(composer.sent[0]!.text).toBe('> See @a.ts\n\n@b.ts then');
        expect(composer.sent[0]!.extras.mentions).toEqual(['b.ts']);
    });

    test('points come back as they were after the composer is drawn anew', async () => {
        const composer = await withPoints();
        await composer.type('yes');
        await composer.remount();
        expect(composer.text()).toBe('One\nyes\nTwo\n');
        await composer.press('Enter', { metaKey: true });
        expect(composer.sent[0]!.extras.quotes).toHaveLength(1);
    });

    test.each([
        ['queue', 'Add to the list. Hold Option or Alt to send it now.'],
        ['steer', 'Steer now. Hold Option or Alt to add it to the list.']
    ] as const)('an Enter that waits for a point leaves the send on %s, with a list above the box', async (delivery, label) => {
        const composer = await withPoints({
            info: infoOf({ activeTurnId: 'turn-1', status: 'running', running: true, queue: [{ id: 'task', text: 'Later', createdAt: 1 }] }),
            host: { useSendDelivery: () => delivery }
        });

        await composer.type('yes');
        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
        expect(notices(composer)).toContain(NOTICE);
        expect(composer.byLabel(label)).not.toBeNull();
        expect(composer.byLabel('Tasks')).not.toBeNull();
        expect(composer.text()).toContain('yes');
        await composer.press('Enter');
        expect(composer.sent.map((entry) => entry.extras.delivery)).toEqual([delivery]);
        expect(composer.sent[0]!.extras.quotes).toHaveLength(1);
    });

    test('a question that opens with a slash is steered, since it is no command', async () => {
        const busy = infoOf({ activeTurnId: 'turn-1', status: 'running', running: true });
        const composer = await withPoints({ info: busy, host: { useSendDelivery: () => 'steer' } }, ['/compact now?']);
        await composer.type('no');
        await composer.press('Enter');
        expect(composer.sent[0]!.extras.delivery).toBe('steer');
    });

    test('a message taken back from the queue is points again', async () => {
        const composer = await mount({
            info: infoOf({
                activeTurnId: 'turn-1',
                status: 'running',
                running: true,
                queue: [{ id: 'queued', text: '> One\n\nyes\n\n---\n\nMore', quotes: [{ from: 0, to: 5, answer: { from: 7, to: 10 } }], createdAt: 1 }]
            })
        });

        await composer.click(composer.byLabel('Edit task 1')!);
        await settle();
        expect(composer.text()).toBe('One\nyes\nMore');
        expect(readDraft(CHAT).quotes).toEqual([{ from: 0, to: 3, answer: { from: 4, to: 7 } }]);
    });
});

describe('steering', () => {
    const busy = infoOf({ activeTurnId: 'turn-1', status: 'running', running: true });

    test('a running turn takes the message when the host steers and the provider can', async () => {
        const composer = await mount({ info: busy, host: { useSendDelivery: () => 'steer' } });
        await composer.type('Also this');
        expect(composer.byLabel('Steer now. Hold Option or Alt to add it to the list.')).not.toBeNull();
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.delivery).toBe('steer');
    });

    test('a message on its way into the turn draws no list, and a task beside it does', async () => {
        const aside = { id: 'aside', text: 'Also this', createdAt: 1, steering: true };
        const composer = await mount({ info: { ...busy, queue: [aside] } });
        expect(composer.byLabel('Tasks')).toBeNull();
        expect(composer.page.host.textContent).not.toContain('Also this');
        await composer.update({ ...busy, queue: [aside, { id: 'task', text: 'Later', createdAt: 2 }] }, []);
        expect(composer.byLabel('Tasks')).not.toBeNull();
        expect(composer.page.host.textContent).not.toContain('Also this');
    });

    test('Alt sends the other way', async () => {
        const composer = await mount({ info: busy, host: { useSendDelivery: () => 'queue' } });
        await composer.type('Also this');
        await composer.click(composer.byLabel('Add to the list. Hold Option or Alt to send it now.')!, { altKey: true });
        expect(composer.sent[0]?.extras.delivery).toBe('steer');
    });

    test('a provider that cannot steer queues, whatever the host prefers', async () => {
        const composer = await mount({ info: busy, capabilities: { steer: false }, host: { useSendDelivery: () => 'steer' } });
        await composer.type('Also this');
        await composer.click(composer.byLabel('Add to the list')!, { altKey: true });
        expect(composer.sent[0]?.extras.delivery).toBe('queue');
    });

    test('the button shows what a press does, also while Option or Alt is held', async () => {
        const composer = await mount({ info: busy });
        await composer.type('Also this');
        const icon = (): string => composer.page.host.querySelector('button[class*="bg-accent"] svg')?.getAttribute('class') ?? '';
        expect(icon()).toContain('list-plus');
        await composer.fire(composer.page.window as unknown as Element, 'keydown', { key: 'Alt', altKey: true });
        expect(icon()).toContain('arrow-up');
        expect(composer.byLabel('Steer now')).not.toBeNull();
        await composer.fire(composer.page.window as unknown as Element, 'keyup', { key: 'Alt', altKey: false });
        expect(icon()).toContain('list-plus');
        await composer.update(infoOf(), []);
        expect(icon()).toContain('arrow-up');
        expect(composer.byLabel('Send')).not.toBeNull();
    });

    test('an answer to what the agent asked goes to the agent, and with Alt onto the list', async () => {
        const asked = infoOf({ queue: [{ id: 'queued', text: 'Later', createdAt: 1 }], queuePaused: true, queueAsked: { turnId: 'turn-1' } });
        const composer = await mount({ info: asked, host: { useCanOrderQueue: () => true } });
        await composer.type('Yes');
        expect(composer.byLabel('Answer. Hold Option or Alt to add it to the list.')).not.toBeNull();
        await composer.press('Enter');
        await composer.type('One more');
        await composer.press('Enter', { altKey: true });
        expect(composer.sent.map(({ text, extras }) => [text, extras.delivery, extras.listed])).toEqual([
            ['Yes', 'steer', undefined],
            ['One more', 'queue', true]
        ]);
    });

    test('the stop button stops the turn', async () => {
        const composer = await mount({ info: busy });
        await composer.click(composer.byLabel('Stop. Shift-click stops sub-agents too')!);
        expect(composer.calls).toEqual([['stopTurn', CHAT, false]]);
    });

    test('the stop button stays beside the send button while the box holds text', async () => {
        const composer = await mount({ info: busy });
        await composer.type('Also this');
        await composer.click(composer.byLabel('Stop. Shift-click stops sub-agents too')!);
        expect(composer.calls).toEqual([['stopTurn', CHAT, false]]);
        expect(composer.text()).toBe('Also this');
    });
});

describe('mentions', () => {
    const searchFiles = async (_scopeId: string, _cwd: string, query: string): Promise<string[]> =>
        ['src/app.ts', 'src/lib/util.ts'].filter((path) => path.includes(query));

    test('@ opens the files of the folder, and Enter picks one as a mention the send carries', async () => {
        const composer = await mount({ host: { searchFiles } });
        await composer.type('Read @');
        await settle();
        expect(optionTexts(composer)).toEqual(['app.tssrc', 'util.tssrc/lib']);
        await composer.press('ArrowDown');
        await composer.press('Enter');
        expect(composer.text()).toBe('Read @src/lib/util.ts ');
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
        await composer.press('Enter');

        expect(composer.sent[0]).toEqual({
            text: 'Read @src/lib/util.ts',
            extras: { delivery: 'queue', mentions: ['src/lib/util.ts'], skills: [], chats: [], attachments: [] }
        });
    });

    test('a query narrows the files once the debounce passed', async () => {
        const composer = await mount({ host: { searchFiles } });
        await composer.type('@util');
        await settle(120);
        expect(optionTexts(composer)).toEqual(['util.tssrc/lib']);
    });

    test('offers files only, never another chat', async () => {
        const composer = await mount({ host: { searchFiles, useReferableChats: () => [{ id: 'other', title: 'Other chat' }] } });
        await composer.type('@');
        await settle();
        expect(optionTexts(composer)).toEqual(['app.tssrc', 'util.tssrc/lib']);
    });

    test('a search that failed says so instead of that nothing matches', async () => {
        const composer = await mount({
            host: {
                searchFiles: async () => {
                    throw new Error('The machine said no');
                }
            }
        });

        await composer.type('@');
        await settle();
        expect(composer.page.host.textContent).toContain('Could not search files');
        expect(composer.page.host.textContent).not.toContain('No files here');
    });

    test('a CLI that does not expand mentions gets no picker', async () => {
        const composer = await mount({ host: { searchFiles }, capabilities: { mentions: false } });
        await composer.type('@');
        await settle();
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
    });

    test('an @ inside code is just text', async () => {
        const composer = await mount({ host: { searchFiles } });
        await composer.type('`@');
        await settle();
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
    });
});

function optionTexts(composer: Mounted): Array<string | null> {
    return [...composer.page.host.querySelectorAll('[role="option"]')].map((option) => option.textContent);
}

describe('# references', () => {
    const referables: Referables = {
        items: [
            { id: 'node-research', name: 'Research', kind: 'note', group: 'canvas' },
            { id: 'view-sketch', name: 'Sketch', kind: 'drawing', group: 'views' },
            { id: 'view-q3', name: 'Research Q3', kind: 'chat', group: 'views', detail: 'Planning' }
        ],
        chatsOnly: false
    };

    test('offers what stands on the canvas, then the views, under a heading each', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('See #Res');
        expect(optionTexts(composer)).toEqual(['Research', 'Research Q3']);
        expect(composer.page.host.textContent).toContain('On this canvas');
        expect(composer.page.host.textContent).toContain('Views');
    });

    test('a pick that was deleted is offered again', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('#Ske');
        await composer.press('Enter');

        for (let i = 0; i < '#Sketch '.length; i++) {
            await composer.press('Backspace');
        }

        expect(composer.text()).toBe('');
        await composer.type('#Ske');
        expect(optionTexts(composer)).toEqual(['Sketch']);
    });

    test('a pick lands as a chip with its whole name, and the send carries a view in references and a chat in chats', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('Draw in #Ske');
        await composer.press('Enter');
        expect(composer.text()).toBe('Draw in #Sketch ');
        await settle();
        const chip = [...composer.page.host.querySelectorAll('.cm-content span')].find((span) => span.className.includes('bg-text/8'));
        expect(chip?.textContent).toBe('Sketch');
        expect(chip?.querySelector('svg')).not.toBeNull();
        await composer.caret(16);
        await composer.type('and #Research');
        await composer.press('ArrowDown');
        await composer.press('Enter');
        expect(composer.text()).toBe('Draw in #Sketch and #Research Q3 ');
        await composer.press('Enter');

        expect(composer.sent[0]).toEqual({
            text: 'Draw in #Sketch and #Research Q3',
            extras: {
                delivery: 'queue',
                mentions: [],
                skills: [],
                chats: ['view-q3'],
                attachments: [],
                references: ['view-sketch'],
                referenceNames: { 'view-q3': 'Research Q3', 'view-sketch': 'Sketch' }
            }
        });
    });

    describe('two views with one name', () => {
        const plans: Referables = {
            items: [
                { id: 'view-canvas', name: 'Plan', kind: 'canvas', group: 'views' },
                { id: 'chat-plan', name: 'Plan', kind: 'chat', group: 'views' }
            ],
            chatsOnly: false
        };

        const both = { chats: ['chat-plan'], references: ['view-canvas'], referenceNames: { 'view-canvas': 'Plan', 'chat-plan': 'Plan 2' } };

        const chipsOf = (text: string, ...references: Array<{ id: string; name: string }>) => ({
            clipboardData: clipboardOf({
                'text/plain': text,
                'application/x-adecore-chips': JSON.stringify({ text, mentions: [], skills: [], references })
            })
        });

        const paste = (composer: Mounted, ...copied: Parameters<typeof chipsOf>) => composer.fire(composer.view().contentDOM, 'paste', chipsOf(...copied));

        async function withFirst(): Promise<Mounted> {
            const composer = await mount({ host: { useReferables: () => plans } });
            await composer.type('#Pl');
            await composer.press('Enter');
            await settle();
            await composer.caret(composer.text().length);

            return composer;
        }

        test('the second pick gets a number, and the send points at both', async () => {
            const composer = await withFirst();
            await composer.type('and #Pl');
            expect(optionTexts(composer)).toEqual(['Plan']);
            await composer.press('Enter');
            expect(composer.text()).toBe('#Plan and #Plan 2 ');
            await composer.press('Enter');
            expect(composer.sent[0]).toMatchObject({ text: '#Plan and #Plan 2', extras: both });
        });

        test('a pick keeps clear of a number that stands in the text', async () => {
            const composer = await withFirst();
            await composer.type('2 weeks, #Pl');
            await composer.press('Enter');
            expect(composer.text()).toBe('#Plan 2 weeks, #Plan 3 ');
        });

        test('an undo that brings a deleted pick back finds its own view again', async () => {
            const composer = await withFirst();
            await act(async () => composer.view().dispatch({ changes: { from: 0, to: 6 }, userEvent: 'delete' }));
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan 2');
            await act(async () => void undo(composer.view()));
            await act(async () => void undo(composer.view()));
            expect(composer.text()).toBe('#Plan ');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras.references).toEqual(['view-canvas']);
        });

        test('a pasted copy gets the number in the same step, which an undo and a redo take whole', async () => {
            const composer = await withFirst();
            await paste(composer, 'and #Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan and #Plan 2');
            expect(composer.view().state.selection.main.head).toBe(composer.text().length);
            await act(async () => void undo(composer.view()));
            expect(composer.text()).toBe('#Plan ');
            await act(async () => void redo(composer.view()));
            expect(composer.text()).toBe('#Plan and #Plan 2');
            await composer.press('Enter');
            expect(composer.sent[0]).toMatchObject({ text: '#Plan and #Plan 2', extras: both });
        });

        test('a view that is there already is pasted under the name it has here', async () => {
            const composer = await withFirst();
            await paste(composer, '#Plan', { id: 'view-canvas', name: 'Plan' });
            await paste(composer, ' and #Plan', { id: 'chat-plan', name: 'Plan' });
            await paste(composer, ' or #Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan #Plan and #Plan 2 or #Plan 2');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras).toMatchObject(both);
        });

        test('a paste leaves the text around it alone and takes the number itself', async () => {
            const composer = await withFirst();
            await composer.type('2 weeks ');
            await paste(composer, '#Plan 2', { id: 'chat-plan', name: 'Plan 2' });
            expect(composer.text()).toBe('#Plan 2 weeks #Plan 2 2');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras.references).toEqual(['view-canvas']);
            expect(composer.sent[0]?.extras.chats).toEqual(['chat-plan']);
        });

        test('a view that is there already becomes words where its name here would read as the other', async () => {
            const composer = await withFirst();
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            await paste(composer, ' in #Plan 2 weeks', { id: 'view-canvas', name: 'Plan' });
            expect(composer.text()).toBe('#Plan #Plan 2 in Plan 2 weeks');
        });

        test('words right behind a paste take nothing out of it', async () => {
            const composer = await withFirst();
            await composer.type('2 weeks');
            await composer.caret('#Plan'.length);
            await paste(composer, ' #Plan 2  #Plan', { id: 'view-canvas', name: 'Plan 2' }, { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan #Plan  #Plan 3 2 weeks');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras).toMatchObject({ chats: ['chat-plan'], references: ['view-canvas'] });
        });

        test('a copy pasted right before words that spell a deleted pick points at its own view', async () => {
            const composer = await withFirst();
            await paste(composer, '#Plan 2 review', { id: 'view-review', name: 'Plan 2 review' });
            expect(composer.text()).toBe('#Plan #Plan 2 review');
            await act(async () => composer.view().dispatch({ changes: { from: 6, to: composer.text().length, insert: 'review' }, userEvent: 'delete' }));
            await composer.caret(6);
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan #Plan 3 review');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras).toMatchObject({ chats: ['chat-plan'], references: ['view-canvas'] });
        });

        test.each(['Planning', 'Plan'])('a copy pasted right after a word is sent beside a pick called %s', async (name) => {
            const items = [{ id: 'view-canvas', name, kind: 'canvas', group: 'views' } as const, plans.items[1]!];
            const composer = await mount({ host: { useReferables: () => ({ items, chatsOnly: false }) } });
            await composer.type(`#${name}`);
            await composer.press('Enter');
            await settle();
            await composer.caret(composer.text().length);
            await composer.type('and');
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            await composer.press('Enter');
            expect(composer.sent[0]?.extras).toMatchObject({ chats: ['chat-plan'], references: ['view-canvas'] });
        });

        test('a paste over a chip keeps the name its view had, so an undo finds every view again', async () => {
            const composer = await withFirst();
            await composer.type('2 weeks, #Pl');
            await composer.press('Enter');
            const text = composer.text();
            await act(async () => composer.view().dispatch({ selection: { anchor: '#Plan '.length, head: text.length } }));
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan #Plan 3');
            await act(async () => void undo(composer.view()));
            expect(composer.text()).toBe(text);
            await composer.press('Enter');

            expect(composer.sent[0]?.extras).toMatchObject({
                references: ['view-canvas'],
                referenceNames: { 'view-canvas': 'Plan', 'chat-plan': 'Plan 3' }
            });
        });

        test('a copy pasted in code stays as it was and points at nothing', async () => {
            const composer = await withFirst();
            await composer.type('``');
            await composer.caret(composer.text().length - 1);
            await paste(composer, '#Plan', { id: 'chat-plan', name: 'Plan' });
            expect(composer.text()).toBe('#Plan `#Plan`');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras).toMatchObject({ chats: [], references: ['view-canvas'] });
        });

        test('a copy with a quote gets the number and keeps its quote', async () => {
            const composer = await withFirst();
            await composer.type('see ');
            const quoted = 'Which port?';

            await act(async () => composer.quote([quoted], 'reply'));
            await composer.type('#Pl');
            await composer.press('Enter');
            await settle();
            await act(async () => composer.view().dispatch({ selection: { anchor: composer.text().indexOf(quoted), head: composer.text().length } }));

            const clipboardData = clipboardOf();
            await composer.fire(composer.view().contentDOM, 'cut', { clipboardData });
            const chips = JSON.parse(clipboardData.data['application/x-adecore-chips']!);
            expect(chips.references).toEqual([{ id: 'chat-plan', name: 'Plan 2' }]);
            await composer.fire(composer.view().contentDOM, 'paste', { clipboardData });
            await composer.press('Enter');
            expect(composer.sent[0]?.text).toContain('#Plan 2');
            expect(composer.sent[0]?.extras).toMatchObject(both);
            expect(composer.sent[0]?.extras.quotes).toHaveLength(1);
        });
    });

    test('the send carries only the references the box draws', async () => {
        const image = { name: 'a.png', mime: 'image/png', data: 'aGVsbG8=' };
        const text = 'see #Plan [image] and @docs #Plan 2.md, not `#Sketch`';
        const from = text.indexOf('[image]');

        writeDraft(CHAT, {
            ...EMPTY_DRAFT,
            text,
            mentions: ['docs #Plan 2.md'],
            attachments: [image],
            imageRefs: [{ from, to: from + '[image]'.length, key: uploadKey(image) }],
            chats: ['chat-gone'],
            references: ['view-plan', 'view-label', 'view-two', 'view-sketch'],
            referenceNames: {
                'view-plan': 'Plan',
                'view-label': 'Plan [Image #1]',
                'view-two': 'Plan 2',
                'view-sketch': 'Sketch',
                'chat-gone': 'Plan 2.md'
            }
        });

        const composer = await mount({ host: { useReferables: () => referables } });
        await settle();
        await composer.press('Enter');

        expect(composer.sent[0]).toMatchObject({ text: 'see #Plan [Image #1] and @docs #Plan 2.md, not `#Sketch`' });
        expect(composer.sent[0]!.extras).toMatchObject({
            mentions: ['docs #Plan 2.md'],
            chats: [],
            references: ['view-plan'],
            referenceNames: { 'view-plan': 'Plan' }
        });
    });

    test.each([
        ['[image]', 'a.png', 'image/png'],
        ['[file]', 'a.pdf', 'application/pdf']
    ])('a deleted file named like %s is not sent for the attachment behind another', async (pill, name, mime) => {
        const attachment = { name, mime, data: 'aGVsbG8=' };
        const from = '@notes '.length;

        writeDraft(CHAT, {
            ...EMPTY_DRAFT,
            text: `@notes ${pill}`,
            mentions: [`notes ${pill}`, 'notes'],
            attachments: [attachment],
            imageRefs: [{ from, to: from + pill.length, key: uploadKey(attachment) }]
        });

        const composer = await mount();
        await settle();
        await composer.press('Enter');

        expect(composer.sent[0]?.extras.mentions).toEqual(['notes']);
    });

    test('the send carries a file and a skill whose chip a longer name or code hides', async () => {
        const text = 'read @Makefile (old) and `run @src/a.ts $review now`';
        writeDraft(CHAT, { ...EMPTY_DRAFT, text, mentions: ['Makefile', 'Makefile (old)', 'src/a.ts'], skills: ['review'] });

        const composer = await mount({ skills: [{ name: 'review', description: '' }] as ChatSkill[] });
        await settle();
        await composer.press('Enter');

        expect(composer.sent[0]).toMatchObject({ text, extras: { mentions: ['Makefile', 'Makefile (old)', 'src/a.ts'], skills: ['review'] } });
    });

    describe('a reference that is read late', () => {
        let answer: (content: string) => void = () => undefined;
        let fail: (error: Error) => void = () => undefined;

        const read = () =>
            new Promise<string>((resolve, reject) => {
                answer = resolve;
                fail = reject;
            });

        const tickets: Referables = { items: [{ id: 'ticket', name: 'Ticket 12', kind: 'note', group: 'views', read }], chatsOnly: false };
        const host: Partial<ChatHost> = { useReferables: () => tickets };

        test('takes the place of its name in what was typed on', async () => {
            const composer = await mount({ host });
            await composer.type('see #tick');
            await composer.press('Enter');
            await composer.type('typed on');
            await act(async () => answer('costs $& more'));
            expect(composer.text()).toBe('see costs $& more typed on');
        });

        test('leaves a box alone that was sent meanwhile', async () => {
            const composer = await mount({ host });
            await composer.type('see #tick');
            await composer.press('Enter');
            await composer.press('Enter');
            expect(composer.sent).toHaveLength(1);
            await act(async () => answer('content'));
            expect(composer.text()).toBe('');
        });

        test('keeps its name in the text when the read fails, and says so', async () => {
            const toasts: ChatToast[] = [];

            const composer = await mount({ host: { ...host, notify: (toast) => void toasts.push(toast) } });
            await composer.type('see #tick');
            await composer.press('Enter');
            await act(async () => fail(new Error('The host said no')));
            expect(toasts).toEqual([{ kind: 'error', title: 'Could not read Ticket 12', description: 'The host said no' }]);
            expect(composer.text()).toBe('see #Ticket 12 ');
        });
    });

    test('a pick whose name is typed away is no longer sent', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('#Ske');
        await composer.press('Enter');
        expect(composer.text()).toBe('#Sketch ');
        await act(async () => composer.view().dispatch({ changes: { from: 0, to: 1 } }));
        await composer.press('Enter');
        expect(composer.sent[0]).toMatchObject({ text: 'Sketch' });
        expect(composer.sent[0]?.extras.references).toBeUndefined();
    });

    test('a machine that only takes chats is offered only chats', async () => {
        const composer = await mount({ host: { useReferables: () => ({ ...referables, chatsOnly: true }) } });
        await composer.type('#Res');
        expect(optionTexts(composer)).toEqual(['Research Q3']);
    });

    test('a heading, a number or a name that matches nothing', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('# Title #1');
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
        await composer.type(' #Zebra');
        expect(composer.page.host.textContent).toContain('Nothing matches');
    });

    test('a host without views offers its chats behind #', async () => {
        const composer = await mount({ host: { useReferableChats: () => [{ id: 'other', title: 'Other chat' }] } });
        await composer.type('#Oth');
        expect(optionTexts(composer)).toEqual(['Other chat']);
    });

    test('punctuation after a name closes the picker, and so does a caret back on a picked chip', async () => {
        const composer = await mount({ host: { useReferables: () => referables } });
        await composer.type('Is #Sketch?');
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
        await composer.type(' and #Ske');
        await composer.press('Enter');
        expect(composer.text()).toBe('Is #Sketch? and #Sketch ');
        await composer.caret(23);
        expect(composer.page.host.querySelector('[role="listbox"]')).toBeNull();
    });
});

/* What a copy or a paste reads and writes, by type, the way a browser's clipboard does. */
function clipboardOf(entries: Record<string, string> = {}) {
    const data: Record<string, string> = { ...entries };

    return {
        data,
        files: [] as File[],
        get types() {
            return Object.keys(data);
        },
        getData: (type: string) => data[type] ?? '',
        setData: (type: string, value: string) => {
            data[type] = value;
        }
    };
}

describe('copy and paste keep chips', () => {
    const referables: Referables = {
        items: [
            { id: 'view-admin', name: 'Admin', kind: 'canvas', group: 'views' },
            { id: 'view-admin-panel', name: 'Admin panel', kind: 'drawing', group: 'views' },
            { id: 'chat-plan', name: 'Plan', kind: 'chat', group: 'views' }
        ],
        chatsOnly: false
    };

    const skills = [{ name: 'review', description: '' }] as ChatSkill[];

    test('a paste with the chips a copy carried makes those chips again, a chat apart from a view', async () => {
        const composer = await mount({ host: { useReferables: () => referables }, skills });
        await settle();
        const text = 'Read @src/a.ts with $review in #Admin panel and #Plan';

        const chips = {
            text,
            mentions: ['src/a.ts'],
            skills: ['review'],
            references: [
                { id: 'view-admin-panel', name: 'Admin panel' },
                { id: 'chat-plan', name: 'Plan' }
            ]
        };

        await composer.fire(composer.view().contentDOM, 'paste', {
            clipboardData: clipboardOf({ 'text/plain': text, 'application/x-adecore-chips': JSON.stringify(chips) })
        });

        expect(composer.text()).toBe(text);
        await composer.press('Enter');

        expect(composer.sent[0]?.extras).toMatchObject({
            mentions: ['src/a.ts'],
            skills: ['review'],
            chats: ['chat-plan'],
            references: ['view-admin-panel']
        });
    });

    test('plain text makes a chip of a skill there is and of a name the project has, the longest first', async () => {
        const composer = await mount({ host: { useReferables: () => referables }, skills });
        await settle();
        const text = 'Run $review and $missing on #Admin panel, not `#Admin`, and pay $20';
        await composer.fire(composer.view().contentDOM, 'paste', { clipboardData: clipboardOf({ 'text/plain': text }) });
        expect(composer.text()).toBe(text);
        await composer.press('Enter');
        expect(composer.sent[0]?.extras).toMatchObject({ skills: ['review'], references: ['view-admin-panel'] });
    });

    /* What an office app puts on the clipboard for copied cells: their text, their markup and a picture of them. */
    const cells = (entries: Record<string, string>, files = [new File(['image'], 'image.png', { type: 'image/png' })]) => ({
        ...clipboardOf(entries),
        files
    });

    test('text that comes with its markup and a picture of itself pastes as the text', async () => {
        const composer = await mount();

        await composer.fire(composer.view().contentDOM, 'paste', {
            clipboardData: cells({ 'text/plain': 'Name\tTotal\nAnn\t12', 'text/html': '<table></table>' })
        });

        await settle();
        expect(composer.text()).toBe('Name\tTotal\nAnn\t12');
        expect(readDraft(CHAT).attachments).toEqual([]);
    });

    test('a copied picture stays a file, with or without markup, and so do several files beside a text', async () => {
        const composer = await mount();
        const target = composer.view().contentDOM;
        await composer.fire(target, 'paste', { clipboardData: cells({ 'text/html': '<img src="a.png">' }) });
        await composer.fire(target, 'paste', { clipboardData: cells({ 'text/plain': 'photo.png' }) });

        await composer.fire(target, 'paste', {
            clipboardData: cells({ 'text/plain': 'a b', 'text/html': '<b>a b</b>' }, [
                new File(['one'], 'one.png', { type: 'image/png' }),
                new File(['two'], 'two.png', { type: 'image/png' })
            ])
        });

        await settle();
        expect(readDraft(CHAT).attachments).toHaveLength(4);
        expect(composer.text()).not.toContain('a b');
    });

    test('a copy of a selection carries the chips it holds whole', async () => {
        const composer = await mount({ host: { useReferables: () => referables }, skills });
        await settle();
        await composer.type('See #Adm');
        await composer.press('ArrowDown');
        await composer.press('Enter');
        expect(composer.text()).toBe('See #Admin panel ');
        await act(async () => composer.view().dispatch({ selection: { anchor: 0, head: 16 } }));
        const clipboardData = clipboardOf();
        await composer.fire(composer.view().contentDOM, 'copy', { clipboardData });
        expect(clipboardData.data['text/plain']).toBe('See #Admin panel');

        expect(JSON.parse(clipboardData.data['application/x-adecore-chips']!)).toEqual({
            text: 'See #Admin panel',
            mentions: [],
            skills: [],
            references: [{ id: 'view-admin-panel', name: 'Admin panel' }]
        });
    });
});

describe('keys over an open picker', () => {
    const skills = [{ name: 'review', description: '' }] as ChatSkill[];
    const listbox = (composer: Mounted): Element | null => composer.page.host.querySelector('[role="listbox"]');

    async function withPicker(text: string): Promise<{ composer: Mounted; left: () => number }> {
        const composer = await mount({ skills });
        let left = 0;
        composer.page.host.addEventListener('keydown', () => (left += 1));
        await settle();
        await composer.type(text);
        expect(listbox(composer)).not.toBeNull();

        return { composer, left: () => left };
    }

    test('Shift+Enter adds a line to what was typed', async () => {
        const { composer } = await withPicker('Please $rev');
        await composer.press('Enter', { shiftKey: true });
        expect(composer.text()).toBe('Please $rev\n');
        expect(composer.sent).toEqual([]);
    });

    test('Cmd+Enter sends what was typed', async () => {
        const { composer } = await withPicker('Please $rev');
        await composer.press('Enter', { metaKey: true });
        expect(composer.sent.map((entry) => entry.text)).toEqual(['Please $rev']);
        expect(listbox(composer)).toBeNull();
    });

    test.each(['Please $rev', '/comp'])('Escape closes the picker over %p first and only then leaves the box', async (text) => {
        const { composer, left } = await withPicker(text);
        await composer.press('Escape');
        expect(listbox(composer)).toBeNull();
        expect(composer.text()).toBe(text);
        expect(left()).toBe(0);

        await composer.press('Escape');
        expect(left()).toBe(1);
    });

    describe('over the commands', () => {
        async function typed(text: string): Promise<Mounted> {
            const composer = await mount({ info: infoOf({ slashCommands: ['deploy'] }) });
            await composer.type(text);
            expect(listbox(composer)).not.toBeNull();

            return composer;
        }

        test.each(['/dep', '/cl', '/deploy'])('Enter after Escape sends %p as typed', async (text) => {
            const composer = await typed(text);
            await composer.press('Escape');
            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual([text]);
        });

        test('Cmd+Enter sends what was typed, and Enter the command the list points at', async () => {
            const asTyped = await typed('/dep');
            await asTyped.press('Enter', { metaKey: true });
            expect(asTyped.sent.map((entry) => entry.text)).toEqual(['/dep']);

            const picked = await typed('/dep');
            await picked.press('Enter');
            expect(picked.sent.map((entry) => entry.text)).toEqual(['/deploy']);
        });

        describe('where one name starts another', () => {
            const slashCommands = ['review', 'review-pr'];

            test.each(['a click', 'Tab'])('Enter sends the command %s picked', async (how) => {
                const composer = await mount({ info: infoOf({ slashCommands }) });
                // The list names the composer's own commands first, so the picked one stands lower than it will once its name is written.
                await composer.type('/');
                const rows = [...composer.page.host.querySelectorAll('[role="option"]')];
                const index = rows.findIndex((option) => option.querySelector('.font-mono')?.textContent === '/review');
                expect(index).toBeGreaterThan(0);

                if (how === 'Tab') {
                    for (let i = 0; i < index; i++) {
                        await composer.press('ArrowDown');
                    }

                    await composer.press('Tab');
                } else {
                    await composer.click(rows[index]!);
                }

                expect(composer.text().trim()).toBe('/review');
                await composer.press('Enter');
                expect(composer.sent.map((entry) => entry.text.trim())).toEqual(['/review']);
            });
        });

        test('a command typed in full still runs with the list closed', async () => {
            const cleared: string[] = [];
            const composer = await mount({ actions: { clear: async (chatId: string) => void cleared.push(chatId) } });
            await composer.type('/clear');
            await composer.press('Escape');
            await composer.press('Enter');
            await settle();
            expect(cleared).toEqual([CHAT]);
            expect(composer.sent).toEqual([]);
        });
    });

    test('typing on after Escape opens the picker again', async () => {
        const { composer } = await withPicker('/comp');
        await composer.press('Escape');
        await composer.type('a');
        expect(listbox(composer)).not.toBeNull();
    });
});

describe('skills and commands', () => {
    const skills = [
        { name: 'review', description: 'Review the change' },
        { name: 'release', description: '' }
    ] as ChatSkill[];

    test('$ opens the skills, and the pick is a skill the send carries', async () => {
        const composer = await mount({ skills });
        await settle();
        await composer.type('Please $rev');
        expect(composer.page.host.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe('Skills');
        await composer.press('Tab');
        expect(composer.text()).toBe('Please $review ');
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.skills).toEqual(['review']);
    });

    describe("the host's own skills", () => {
        const mark = { title: 'Host', path: 'M0 0h24v24H0z' };
        const ownSkills = [{ name: 'own-design', title: 'design', description: 'Design a screen', icon: mark }];
        const cliSkills = [{ name: 'design', description: '' }, ...skills] as ChatSkill[];

        test('are the only ones offered where the backend runs no skills of a CLI', async () => {
            const composer = await mount({ skills: cliSkills, capabilities: { skills: false }, host: { useSkills: () => ownSkills } });
            await settle();
            await composer.type('$des');
            expect([...composer.page.host.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual(['designDesign a screen']);
        });

        test('are the only ones a draft from another provider still sends there, while the text stays', async () => {
            writeDraft(CHAT, { ...EMPTY_DRAFT, text: '$review with $own-design', skills: ['review', 'own-design'] });
            const composer = await mount({ skills: cliSkills, capabilities: { skills: false }, host: { useSkills: () => ownSkills } });
            await settle();
            expect(composer.page.host.querySelectorAll('.text-skill')).toHaveLength(1);
            await composer.press('Enter');
            expect(composer.sent[0]).toMatchObject({ text: '$review with $own-design', extras: { skills: ['own-design'] } });
        });

        test('stand above a CLI skill of the same title under their own mark, found by title', async () => {
            const composer = await mount({ skills: cliSkills, host: { useSkills: () => ownSkills } });
            await settle();
            await composer.type('$des');
            const options = [...composer.page.host.querySelectorAll('[role="option"]')];

            expect(options.map((option) => option.textContent)).toEqual(['designDesign a screen', '$design']);
            expect(options[0]?.querySelector('path')?.getAttribute('d')).toBe(mark.path);
            expect(options[1]?.querySelector('path')?.getAttribute('d')).not.toBe(mark.path);
        });

        test('draw their title as the chip, while the text, the send and a copy hold $name', async () => {
            const composer = await mount({ skills: cliSkills, host: { useSkills: () => ownSkills } });
            await settle();
            await composer.type('$des');
            await composer.press('Tab');

            expect(composer.text()).toBe('$own-design ');
            expect(composer.view().contentDOM.textContent).toContain('design');
            expect(composer.view().contentDOM.textContent).not.toContain('$own-design');
            await act(async () => composer.view().dispatch({ selection: { anchor: 0, head: 11 } }));
            const clipboardData = clipboardOf();
            await composer.fire(composer.view().contentDOM, 'copy', { clipboardData });

            expect(clipboardData.data['text/plain']).toBe('$own-design');
            expect(JSON.parse(clipboardData.data['application/x-adecore-chips']!)).toMatchObject({ text: '$own-design', skills: ['own-design'] });
            await composer.press('Enter');
            expect(composer.sent[0]).toMatchObject({ text: '$own-design', extras: { skills: ['own-design'] } });
        });

        test('come back as a chip from a paste of their copy', async () => {
            const composer = await mount({ skills: cliSkills, host: { useSkills: () => ownSkills } });
            await settle();
            const chips = { text: 'Use $own-design now', mentions: [], skills: ['own-design'], references: [] };

            await composer.fire(composer.view().contentDOM, 'paste', {
                clipboardData: clipboardOf({ 'text/plain': chips.text, 'application/x-adecore-chips': JSON.stringify(chips) })
            });

            expect(composer.text()).toBe('Use $own-design now');
            await composer.press('Enter');
            expect(composer.sent[0]?.extras.skills).toEqual(['own-design']);
        });
    });

    test('/ lists the commands, and /clear asks before it clears a chat whose turn is in the way', async () => {
        const calls: Array<[string, boolean]> = [];

        const composer = await mount({
            actions: {
                clear: async (chatId: string, force: boolean) => {
                    calls.push([chatId, force]);

                    if (!force) {
                        throw new ChatTransportError('chat-busy', 'busy');
                    }
                }
            }
        });

        await composer.type('/cl');
        const listbox = composer.page.host.querySelector('[role="listbox"]')!;
        expect(listbox.getAttribute('aria-label')).toBe('Commands');
        expect(listbox.textContent).toContain('/clear');
        await composer.press('Enter');
        await settle();
        expect(composer.sent).toEqual([]);
        expect(composer.text()).toBe('');
        expect(calls).toEqual([[CHAT, false]]);
        const dialog = composer.propsOf('PromptDialog') as { open: boolean; onConfirm(): Promise<void> };
        expect(dialog.open).toBe(true);
        await act(() => dialog.onConfirm());
        expect((composer.propsOf('PromptDialog') as { open: boolean }).open).toBe(false);

        expect(calls).toEqual([
            [CHAT, false],
            [CHAT, true]
        ]);
    });

    test('a command with a capital in its name is found once that letter is typed', async () => {
        const composer = await mount({
            skills: [{ name: 'fixIssue', description: '' }] as ChatSkill[],
            info: infoOf({ slashCommands: ['fixIssue'] })
        });
        await settle();
        await composer.type('/fixIssue');
        await composer.press('Enter');
        expect(composer.text()).toBe('$fixIssue ');
        expect(composer.sent).toEqual([]);
    });

    describe("the host's own commands", () => {
        const asked: string[] = [];
        let answer: (text: string) => void = () => undefined;

        const host: Partial<ChatHost> = {
            useExpandingCommands: () => [
                {
                    name: 'tpl',
                    hint: '',
                    expand: (args) => {
                        asked.push(args);

                        return new Promise((resolve) => (answer = resolve));
                    }
                }
            ]
        };

        beforeEach(() => {
            asked.length = 0;
        });

        test.each([
            ['/tp', {}, ''],
            ['/tpl', { metaKey: true }, ''],
            ['/tpl some args', {}, 'some args'],
            ['/tpl one\ntwo', {}, 'one\ntwo']
        ])('Enter on %p turns it into the prompt instead of sending it', async (text, modifiers, args) => {
            const composer = await mount({ host });
            await composer.type(text);
            await composer.press('Enter', modifiers);
            expect(asked).toEqual([args]);
            await act(async () => answer('Expanded prompt'));
            expect(composer.text()).toBe('Expanded prompt');
            expect(composer.sent).toEqual([]);

            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['Expanded prompt']);
        });

        test('a late expansion keeps what was typed after the command', async () => {
            const composer = await mount({ host });
            await composer.type('/tpl');
            await composer.press('Tab');
            await composer.type(' and more');
            await act(async () => answer('Expanded'));
            expect(composer.text()).toBe('Expanded and more');
        });

        test('a late expansion leaves a box alone that no longer holds the command', async () => {
            const composer = await mount({ host });
            await composer.type('/tpl');
            await composer.press('Tab');
            await act(async () => composer.view().dispatch({ changes: { from: 0, to: 4, insert: 'Other' }, userEvent: 'input.type' }));
            await act(async () => answer('Expanded'));
            expect(composer.text()).toBe('Other');
        });

        test('an expansion that failed says so and leaves the command as typed', async () => {
            const toasts: ChatToast[] = [];

            const expand = async (): Promise<string> => {
                throw new Error('The host said no');
            };

            const composer = await mount({
                host: { useExpandingCommands: () => [{ name: 'tpl', hint: '', expand }], notify: (toast) => void toasts.push(toast) }
            });

            await composer.type('/tpl');
            await composer.press('Enter');
            await settle();
            expect(toasts).toEqual([{ kind: 'error', title: 'Could not fill in /tpl', description: 'The host said no' }]);
            expect(composer.text()).toBe('/tpl');
        });
    });

    test('a refused /compact says so', async () => {
        const composer = await mount({
            actions: {
                compact: async () => {
                    throw new Error('The machine said no');
                }
            }
        });

        await composer.type('/compact');
        await composer.press('Enter');
        await settle();
        expect(notices(composer)).toEqual(['Could not compact context']);
    });

    test('a command of the CLI goes out as text', async () => {
        const composer = await mount({ info: infoOf({ slashCommands: ['init'] }) });
        await composer.type('/init');
        await composer.press('Enter');
        expect(composer.sent).toEqual([{ text: '/init', extras: {} }]);
    });
});

describe('a question card', () => {
    const question: ChatQuestionItem = {
        id: 'question-1',
        kind: 'question',
        createdAt: 10,
        turnId: 'turn-1',
        requestId: 'request-1',
        questions: [{ id: 'q', header: 'Pick', question: 'Which one?', choices: [{ label: 'Yes', description: '' }], multiSelect: false }],
        answers: null,
        state: 'pending'
    };

    test('an undo in the composer after the card was answered leaves the draft', async () => {
        const answered: unknown[][] = [];
        writeDraft(CHAT, { ...EMPTY_DRAFT, text: 'Draft words' });

        const composer = await mount({
            info: infoOf({ status: 'needs-you', activeTurnId: 'turn-1', running: true }),
            items: [question],
            actions: { answer: async (...args: unknown[]) => void answered.push(args) }
        });

        await settle();
        const choice = [...composer.page.host.querySelectorAll('button')].find((button) => button.textContent === 'Yes')!;
        await composer.click(choice);
        const answer = [...composer.page.host.querySelectorAll('button')].find((button) => button.textContent === 'Answer')!;
        await composer.click(answer);
        expect(answered).toEqual([[CHAT, 'request-1', { q: 'Yes' }]]);

        await act(async () => useChats.getState().reset(`${SCOPE_ID}/${CHAT}`, infoOf(), [{ ...question, state: 'answered', answers: { q: 'Yes' } }]));

        await settle();

        await act(async () => {
            undo(composer.view());
        });

        expect(composer.text()).toBe('Draft words');
        expect(readDraft(CHAT).text).toBe('Draft words');
    });

    test('an answer half typed is there again when the composer comes back, and gone once it was sent', async () => {
        const open = { ...question, id: 'question-2', requestId: 'request-2', questions: [{ ...question.questions[0]!, choices: [] }] };

        const composer = await mount({
            info: infoOf({ status: 'needs-you', activeTurnId: 'turn-1', running: true }),
            items: [open],
            actions: { answer: async () => undefined }
        });

        const draftOf = (): PromptDraft => composer.propsOf('PromptView')!.draft as PromptDraft;
        const { onDraft } = composer.propsOf('PromptView') as { onDraft(draft: PromptDraft): void };
        const typed: PromptDraft = { ...draftOf(), answers: { q: { choices: [], text: 'The second one', custom: true } } };
        await act(async () => onDraft(typed));
        await composer.remount();
        expect(draftOf()).toEqual(typed);

        const answer = [...composer.page.host.querySelectorAll('button')].find((button) => button.textContent === 'Answer')!;
        await composer.click(answer);
        await composer.remount();
        expect(draftOf().answers).toEqual({});
    });
});

describe('a draft on its way to storage', () => {
    /* Browser storage and a clock that stands still for a test; what is stored is read raw, since `readDraft` would flush. */
    const withStoredDrafts = (): (() => Record<string, { text: string }>) => {
        const { items, restore } = lendLocalStorage();
        jest.useFakeTimers();

        cleanups.push(() => {
            jest.useRealTimers();
            restore();
        });

        return () => JSON.parse([...items.values()].find((value) => value.includes('"text"')) ?? '{}');
    };

    test('waits while typing and is written once the delay has passed', async () => {
        const stored = withStoredDrafts();
        const composer = await mount();
        await composer.type('Half');

        expect(stored()).toEqual({});

        await act(async () => {
            jest.advanceTimersByTime(DRAFT_WRITE_DELAY_MS);
        });

        expect(stored()[CHAT]?.text).toBe('Half');
    });

    test('is written when the composer leaves, however recent the last key', async () => {
        const stored = withStoredDrafts();
        const composer = await mount();
        await composer.type('Half a thought');

        expect(stored()).toEqual({});

        await composer.remount();

        expect(stored()[CHAT]?.text).toBe('Half a thought');
    });

    test('is not written by a box that opens on it', async () => {
        const stored = withStoredDrafts();
        writeDraft(CHAT, { ...EMPTY_DRAFT, text: 'Kept' });
        const write = spyOn(localStorage, 'setItem');
        const composer = await mount();
        flushDrafts();

        expect(write).not.toHaveBeenCalled();

        await composer.type(', and more');
        flushDrafts();

        expect(stored()[CHAT]?.text).toBe('Kept, and more');
    });

    test('is written when the box is drawn for another chat', async () => {
        const stored = withStoredDrafts();
        const composer = await mount();
        await composer.type('For the first chat');

        expect(stored()).toEqual({});

        await composer.switchChat('other');

        expect(stored()[CHAT]?.text).toBe('For the first chat');
    });
});

describe('drafts and history', () => {
    test('a draft outlives the composer that held it', async () => {
        const composer = await mount();
        await composer.type('Half a thought');
        expect(readDraft(CHAT).text).toBe('Half a thought');
        await composer.remount();
        expect(composer.text()).toBe('Half a thought');
    });

    test('the arrow keys walk back through what was sent, and Escape puts the box back', async () => {
        const items = [
            { id: 'one', kind: 'user', turnId: 'turn-1', createdAt: 1, text: 'First prompt' },
            { id: 'two', kind: 'user', turnId: 'turn-2', createdAt: 2, text: 'Second prompt' }
        ] as ChatThreadItem[];

        const composer = await mount({ items });
        await composer.press('ArrowUp');
        expect(composer.text()).toBe('Second prompt');
        // A recalled prompt walks on from its first character up and from its last one down.
        await composer.caret(0);
        await composer.press('ArrowUp');
        expect(composer.text()).toBe('First prompt');
        await composer.caret('First prompt'.length);
        await composer.press('ArrowDown');
        expect(composer.text()).toBe('Second prompt');
        await composer.press('Escape');
        expect(composer.text()).toBe('');
    });

    describe('what comes in while a prompt is recalled', () => {
        const items = [
            { id: 'one', kind: 'user', turnId: 'turn-1', createdAt: 1, text: 'First prompt' },
            { id: 'two', kind: 'user', turnId: 'turn-2', createdAt: 2, text: 'Old\r\nprompt' }
        ] as ChatThreadItem[];

        test('a message the host refused stays in the box after Escape', async () => {
            let answer: (taken: boolean) => void = () => undefined;
            const composer = await mount({ items, onSend: () => new Promise<boolean>((resolve) => (answer = resolve)) });
            await composer.type('message A');
            await composer.press('Enter');
            await composer.press('ArrowUp');
            expect(composer.text()).toBe('Old\nprompt');

            await act(async () => answer(false));
            await settle();
            await composer.press('Escape');
            expect(composer.text()).toBe('message A\n\nOld\nprompt');
        });

        test('Escape still puts the box back when nothing came in, whatever line ends the prompt has', async () => {
            const composer = await mount({ items });
            await composer.press('ArrowUp');
            await composer.press('Escape');
            expect(composer.text()).toBe('');
        });
    });

    test('a prompt that is recalled goes out with the skills, chats and references it was sent with', async () => {
        const items = [
            {
                id: 'one',
                kind: 'user',
                turnId: 'turn-1',
                createdAt: 1,
                text: '$review look at #Design and #Plan',
                skills: ['review'],
                chats: ['chat-plan'],
                references: ['view-design'],
                referenceNames: { 'view-design': 'Design', 'chat-plan': 'Plan' }
            }
        ] as ChatThreadItem[];

        // The view was renamed since, so only the name it was sent under finds it in the text.
        const referables: Referables = {
            items: [
                { id: 'view-design', name: 'Design v2', kind: 'canvas', group: 'views' },
                { id: 'chat-plan', name: 'Plan', kind: 'chat', group: 'views' }
            ],
            chatsOnly: false
        };

        const composer = await mount({ items, host: { useReferables: () => referables }, skills: [{ name: 'review', description: '' }] as ChatSkill[] });
        await settle();
        await composer.press('ArrowUp');
        await composer.press('Enter');

        expect(composer.sent[0]).toMatchObject({
            text: '$review look at #Design and #Plan',
            extras: {
                skills: ['review'],
                chats: ['chat-plan'],
                references: ['view-design'],
                referenceNames: { 'view-design': 'Design', 'chat-plan': 'Plan' }
            }
        });
    });
});

describe('the stash', () => {
    /* Hydrates the shelf first, since it reads storage on its first use and would put its own list over this one. */
    const shelve = (prompt: StashedPrompt): void => {
        useStash.getState();
        useStash.setState({ prompts: [prompt] });
        cleanups.push(() => useStash.setState({ prompts: [] }));
    };

    test('a restored prompt keeps the chats the project has and says it left the others out', async () => {
        shelve({
            id: 'stash-1',
            text: 'See #Other chat there',
            mentions: [],
            skills: [],
            chats: ['other', 'foreign'],
            attachments: [],
            createdAt: 1,
            references: []
        });

        const composer = await mount({ host: { useReferableChats: () => [{ id: 'other', title: 'Other chat' }] } });
        await composer.press('s', { metaKey: true, code: 'KeyS' });
        expect(composer.text()).toBe('See #Other chat there');
        expect(readDraft(CHAT).chats).toEqual(['other']);
        expect(composer.page.host.querySelector('[role="status"]')?.textContent).toBe('Left out 1 chat from another project');
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.chats).toEqual(['other']);
    });

    test('a restored prompt whose chats all remain says nothing', async () => {
        shelve({ id: 'stash-1', text: 'See there', mentions: [], skills: [], chats: ['other'], attachments: [], createdAt: 1, references: [] });
        const composer = await mount({ host: { useReferableChats: () => [{ id: 'other', title: 'Other chat' }] } });
        await composer.press('s', { metaKey: true, code: 'KeyS' });
        expect(readDraft(CHAT).chats).toEqual(['other']);
        expect(composer.page.host.querySelector('[role="status"], [role="alert"]')).toBeNull();
    });

    test('a prompt restored from the menu goes under what a person was typing', async () => {
        const composer = await mount({ skills: [{ name: 'review', description: '' }] as ChatSkill[] });
        await settle();
        await composer.type('Half a thought');

        const { onRestore } = composer.propsOf('ComposerPlusMenu') as { onRestore(prompt: StashedPrompt): void };

        await act(async () =>
            onRestore({ id: 'stash-1', text: 'Then $review', mentions: [], skills: ['review'], chats: [], attachments: [], createdAt: 1, references: [] })
        );

        expect(composer.text()).toBe('Half a thought\n\nThen $review');
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.skills).toEqual(['review']);
    });
});

describe('the + menu', () => {
    const labels = (rows: HTMLElement[]): string[] => rows.map((row) => row.textContent?.trim() ?? '');

    test('offers only the sigils this chat answers, and without a stashed prompt only the stash item, off for an empty draft', async () => {
        const composer = await mount({ capabilities: { mentions: false } });
        const rows = await menuRows(composer, 'ComposerPlusMenu');
        // The shortcut reads as the platform writes it, ⌘S on a Mac and Ctrl+S elsewhere.
        expect(labels(rows).map((label) => label.replace(/(⌘|Ctrl\+)S$/, ''))).toEqual(['Attach files…', 'Stash this prompt', 'Commands/']);
        expect(rows[1]!.getAttribute('aria-disabled')).toBe('true');
        expect(rows[2]!.getAttribute('aria-disabled')).toBeNull();
    });

    test('with stashed prompts, stashing moves into their submenu', async () => {
        useStash.getState();
        useStash.setState({ prompts: [{ id: 'stash-1', text: 'Later', mentions: [], skills: [], chats: [], attachments: [], createdAt: 1, references: [] }] });
        cleanups.push(() => useStash.setState({ prompts: [] }));
        const composer = await mount({ capabilities: { mentions: false } });
        // linkedom draws no submenu outside an open menu, so the test reads what the submenu was given.
        const popup = composer.propsOf('ComposerPlusMenu', 'MenuPopup') as { children: ReactNode };

        const submenu = elementNamed(popup.children, 'StashedPrompts')!;
        const stashItem = submenu.props.children as ReactElement<{ children: ReactNode }>;
        expect(submenu.props.prompts).toHaveLength(1);
        expect(Children.toArray(stashItem.props.children)).toContain('Stash this prompt');
    });

    test('a picked sigil goes in at the caret, where its picker reads on', async () => {
        const composer = await mount({ host: { searchFiles: async () => [] } });
        await composer.type('Look');
        const rows = await menuRows(composer, 'ComposerPlusMenu');
        expect(labels(rows)).toContain('Mention a file@');
        expect(rows.find((row) => row.textContent?.startsWith('Commands'))?.getAttribute('aria-disabled')).toBe('true');
        await composer.click(rows.find((row) => row.textContent?.startsWith('Mention a file'))!);
        expect(composer.text()).toBe('Look @');
    });

    test('stashing from the menu puts the draft away and clears the box', async () => {
        useStash.getState();
        cleanups.push(() => useStash.setState({ prompts: [] }));
        const composer = await mount();
        await composer.type('Keep this');
        const rows = await menuRows(composer, 'ComposerPlusMenu');
        await composer.click(rows.find((row) => row.textContent?.startsWith('Stash this prompt'))!);
        expect(useStash.getState().prompts.map((prompt) => prompt.text)).toEqual(['Keep this']);
        expect(composer.text()).toBe('');
    });
});

describe('the status line', () => {
    const where = (composer: Mounted): HTMLElement | null => composer.page.host.querySelector('[aria-label="Where this chat works"]');

    test("draws the host's items under the card, and nothing without them", async () => {
        const items: ComposerStatusItem[] = [
            { id: 'branch', icon: GitBranch, label: 'feat/composer', details: [{ icon: GitBranch, label: 'feat/composer', mono: true }] },
            { id: 'machine', icon: Server, label: 'Mac mini', side: 'end' }
        ];

        const composer = await mount({ host: { useComposerStatus: () => items } });
        expect(where(composer)?.textContent).toBe('feat/composerMac mini');
        expect((await mount()).page.host.querySelector('[aria-label="Where this chat works"]')).toBeNull();
        expect(where(await mount({ host: { useComposerStatus: () => [] } }))).toBeNull();
    });
});

describe('continuing after a stop', () => {
    const stopped = [
        { id: 'turn-1', kind: 'turn', createdAt: 10, turnId: 'turn-1', state: 'aborted', endedAt: 20, costUsd: 0 },
        { id: 'user-1', kind: 'user', createdAt: 11, turnId: 'turn-1', text: 'Do the thing' }
    ] as ChatThreadItem[];

    test('an empty box after a stopped turn offers Continue instead of Send', async () => {
        const composer = await mount({ items: stopped });
        expect(composer.byLabel('Send')).toBeNull();
        expect(composer.page.host.textContent).toContain('Continue');
    });

    test('Continue sends the plain prompt once and hides while the reply is pending', async () => {
        const composer = await mount({ items: stopped });
        await composer.click(continueButton(composer)!);
        expect(composer.sent).toEqual([{ text: 'Continue.', extras: {} }]);
        expect(continueButton(composer)).toBeUndefined();
    });

    const continueButton = (composer: Mounted): HTMLButtonElement | undefined =>
        [...composer.page.host.querySelectorAll('button')].find((candidate) => candidate.textContent === 'Continue');

    describe('where Stop just was', () => {
        const busy = infoOf({ activeTurnId: 'turn-1', status: 'running', running: true });
        const STOP = 'Stop. Shift-click stops sub-agents too';

        async function stoppedByClick(): Promise<Mounted> {
            setSystemTime(1_000_000);
            cleanups.push(() => void setSystemTime());
            const composer = await mount({ info: busy });
            await composer.click(composer.byLabel(STOP)!, { detail: 1 });
            await composer.update(infoOf(), stopped);

            return composer;
        }

        test('the second click of a double click does not continue the turn', async () => {
            const composer = await stoppedByClick();
            // Later than the grace period, as a system with a slow double click counts it.
            setSystemTime(1_000_800);
            await composer.click(continueButton(composer)!, { detail: 2 });
            expect(composer.sent).toEqual([]);
        });

        test('a click right after Stop left does not continue the turn, and a later one does', async () => {
            const composer = await stoppedByClick();
            setSystemTime(1_000_200);
            await composer.click(continueButton(composer)!, { detail: 1 });
            expect(composer.sent).toEqual([]);

            setSystemTime(1_000_600);
            await composer.click(continueButton(composer)!, { detail: 1 });
            expect(composer.sent.map((entry) => entry.text)).toEqual(['Continue.']);
        });
    });

    test('a typed send after a stop never shows Continue in between', async () => {
        const composer = await mount({ items: stopped });
        await composer.type('Instead, do this');
        await composer.press('Enter');
        expect(composer.sent.map((entry) => entry.text)).toEqual(['Instead, do this']);
        expect(continueButton(composer)).toBeUndefined();
    });

    test('a send the host did not take brings Continue back', async () => {
        const composer = await mount({ items: stopped, onSend: async () => false });
        await composer.click(continueButton(composer)!);
        await settle();
        expect(continueButton(composer)).toBeDefined();
    });

    const UNSURE = 'Continue may already be sent. Check the conversation before you try again.';

    const lost: Array<[string, Options['onSend']]> = [
        ['the host says so', async () => 'uncertain' as const],
        ['the link dropped before the answer', () => Promise.reject(new ChatTransportError('disconnected', 'The link closed before the answer came'))],
        ['the request timed out', () => Promise.reject(new ChatTransportError('timeout', 'No answer in time'))]
    ];

    for (const [name, onSend] of lost) {
        test(`a Continue whose answer never came says so when ${name}, and is offered again without being sent again`, async () => {
            const composer = await mount({ items: stopped, onSend });
            await composer.click(continueButton(composer)!);
            await settle();

            expect(notices(composer)).toEqual([UNSURE]);
            expect(continueButton(composer)).toBeDefined();
            expect(composer.sent).toEqual([{ text: 'Continue.', extras: {} }]);
            // Nothing of it is in the box or beside it: there is no draft to bring back.
            expect(composer.text()).toBe('');
        });
    }

    test('a Continue the host refused comes back and says nothing of the kind', async () => {
        const refused = await mount({ items: stopped, onSend: async () => 'refused' as const });
        await refused.click(continueButton(refused)!);
        await settle();
        expect(notices(refused)).toEqual([]);
        expect(continueButton(refused)).toBeDefined();
    });

    test('a Continue the host took stays away and says nothing', async () => {
        const taken = await mount({ items: stopped, onSend: async () => 'sent' as const });
        await taken.click(continueButton(taken)!);
        await settle();
        expect(notices(taken)).toEqual([]);
        expect(continueButton(taken)).toBeUndefined();
    });

    test('a read-only composer offers no Continue', async () => {
        expect(continueButton(await mount({ items: stopped, readOnly: true }))).toBeUndefined();
    });

    test('a disabled composer offers no Continue', async () => {
        expect(continueButton(await mount({ items: stopped, disabled: true }))).toBeUndefined();
    });

    test('a request that waits on a person comes before Continue', async () => {
        const composer = await mount({ items: stopped, info: infoOf({ status: 'needs-you' }) });
        expect(continueButton(composer)).toBeUndefined();
    });

    test('Continue waits while a configuration change is on its way', async () => {
        let finish: () => void = () => undefined;

        const composer = await mount({
            items: stopped,
            actions: { configure: () => new Promise<void>((resolve) => (finish = resolve)) }
        });

        await act(async () => {
            (composer.propsOf('RunSettings')!.onMode as (mode: string) => void)('auto');
        });

        expect(continueButton(composer)!.disabled).toBe(true);
        await act(async () => finish());
        expect(continueButton(composer)!.disabled).toBe(false);
    });

    test('typing brings the send button back, and clearing the box brings Continue back', async () => {
        const composer = await mount({ items: stopped });
        await composer.type('Instead, do this');
        expect(composer.byLabel('Send')).not.toBeNull();
        expect(composer.page.host.textContent).not.toContain('Continue');

        // The editor's own Mod key follows the platform the tests run on, so the box is emptied by a change and not by Mod-a.
        await act(async () => {
            const view = composer.view();
            view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' }, userEvent: 'delete.selection' });
        });

        expect(composer.byLabel('Send')).toBeNull();
        expect(composer.page.host.textContent).toContain('Continue');
    });

    test('Enter on the empty box sends nothing', async () => {
        const composer = await mount({ items: stopped });
        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
    });

    test('a turn that finished offers the send button as before', async () => {
        const composer = await mount({ items: [{ ...stopped[0], state: 'done' }] as ChatThreadItem[] });
        expect(composer.byLabel('Send')).not.toBeNull();
        expect(composer.page.host.textContent).not.toContain('Continue');
    });
});

describe('continuing on another account after a usage limit', () => {
    const limited = infoOf({ status: 'error', limit: { kind: 'usage' } });
    // The chat's own account and Home write their conversations to one folder, so Home takes the chat over and Work forks it.
    const SHARED = '/home/sam/.claude/projects';

    function status(id: string, state: ProviderAccountStatus['state'] = 'ready', transcripts = `/home/sam/.${id}/projects`): ProviderAccountStatus {
        return { id, kind: 'claude', state, email: null, plan: null, organization: null, home: '', transcripts, message: null, checkedAt: 1 };
    }

    const accounts: ProviderAccounts = {
        accounts: {
            claude: { kind: 'claude' },
            claude_work: { kind: 'claude', label: 'Work' },
            claude_home: { kind: 'claude', label: 'Home' },
            claude_off: { kind: 'claude', label: 'Off', enabled: false },
            claude_out: { kind: 'claude', label: 'Out' },
            claude_full: { kind: 'claude', label: 'Full' },
            claude_new: { kind: 'claude', label: 'New' }
        },
        statuses: [
            status('claude', 'ready', SHARED),
            status('claude_work'),
            status('claude_home', 'ready', SHARED),
            status('claude_off'),
            status('claude_out', 'signed-out'),
            status('claude_full'),
            status('claude_new')
        ]
    };

    function plan(id: string, session: number, { weekly = 0.1, checkedAt = Date.now() } = {}): UsageLimitsProvider {
        return {
            kind: 'claude',
            account: { id, label: id },
            plan: 'max',
            checkedAt,
            source: 'probe',
            windows: [
                { id: 'session', kind: 'session', label: 'Session', used: session, resetsAt: null, durationMs: null },
                { id: 'weekly', kind: 'weekly', label: 'Weekly', used: weekly, resetsAt: null, durationMs: null }
            ],
            cost: null,
            unavailable: null
        };
    }

    // The chat's own account is spent; of the rest only Work and Home can take a turn, Home with the least spent.
    const spent = [
        plan('claude', 1),
        plan('claude_off', 0),
        plan('claude_out', 0),
        plan('claude_full', 0.1, { weekly: 1 }),
        plan('claude_new', 0, { checkedAt: 0 })
    ];

    const roomy: UsageLimitsSnapshot = { providers: [...spent, plan('claude_work', 0.6), plan('claude_home', 0.2)] };

    const continued = (composer: Mounted): unknown[] => composer.calls.filter(([name]) => name === 'continueOn').map(([, ...args]) => args);

    const continueButtons = (composer: Mounted): HTMLElement[] => [...composer.page.host.querySelectorAll<HTMLElement>('[aria-label^="Continue on"]')];

    test('suggests the account with the least spent, and goes on there with one click', async () => {
        const composer = await mount({ info: limited, accounts, limits: roomy });
        const suggestion = composer.byLabel('Continue on Home')!;
        expect(suggestion.textContent).toBe('Continue onHome');
        expect(composer.byLabel('Choose another account')?.getAttribute('aria-haspopup')).toBe('menu');
        await composer.click(suggestion);
        expect(continued(composer)).toEqual([[CHAT, 'claude_home']]);
    });

    test('the menu lists every account with room, least spent first with its session, and a pick goes on there', async () => {
        const composer = await mount({ info: limited, accounts, limits: roomy });
        const rows = await menuRows(composer, 'ContinueOn');
        expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual(['Continue on Home', 'Continue on Work in a fork']);
        expect(rows[0]!.textContent).toStartWith('Home');
        expect(rows[0]!.textContent).toContain('20%');
        expect(rows[1]!.textContent).toStartWith('Work');
        expect(rows[1]!.textContent).toContain('60%');
        expect(rows[0]!.textContent).not.toContain('in a fork');
        expect(rows[1]!.textContent).toContain('in a fork');

        for (const name of ['Off', 'Out', 'Full', 'New']) {
            expect(rows.some((row) => row.textContent?.includes(name))).toBe(false);
        }

        await composer.click(rows[1]!);
        expect(continued(composer)).toEqual([[CHAT, 'claude_work']]);
    });

    test('one account with room is offered without a menu', async () => {
        const composer = await mount({ info: limited, accounts, limits: { providers: [...spent, plan('claude_work', 0.6), plan('claude_home', 1)] } });
        expect(continueButtons(composer).map((button) => button.getAttribute('aria-label'))).toEqual(['Continue on Work']);
        expect(composer.byLabel('Choose another account')).toBeNull();
    });

    test('a long account name truncates inside the button, while its label and the title keep it whole', async () => {
        const name = 'Claude Code secondary account for the weekend';
        const long: ProviderAccounts = { ...accounts, accounts: { ...accounts.accounts, claude_home: { kind: 'claude', label: name } } };
        const composer = await mount({ info: limited, accounts: long, limits: roomy });
        const suggestion = composer.byLabel(`Continue on ${name}`)!;
        const shown = [...suggestion.querySelectorAll('span')].find((span) => span.childElementCount === 0 && span.textContent === name);
        expect(shown?.classList.contains('truncate')).toBe(true);
        expect(composer.page.host.textContent).toContain('Stopped on a usage limit');
    });

    test('no account with room offers nothing', async () => {
        const composer = await mount({ info: limited, accounts, limits: { providers: spent } });
        expect(composer.page.host.textContent).toContain('Stopped on a usage limit');
        expect(continueButtons(composer)).toEqual([]);
        expect(composer.byLabel('Choose another account')).toBeNull();
    });

    test('a failed switch says so and leaves the bar to try again', async () => {
        const notices: ChatToast[] = [];

        const composer = await mount({
            info: limited,
            accounts,
            limits: roomy,
            host: { notify: (toast) => void notices.push(toast) },
            actions: {
                continueOn: async () => {
                    throw new Error('The machine said no');
                }
            }
        });

        const rows = await menuRows(composer, 'ContinueOn');
        await composer.click(rows[1]!);
        await settle();
        expect(notices).toEqual([{ kind: 'error', title: 'Could not continue on Work', description: 'The machine said no' }]);
        expect((composer.byLabel('Continue on Home') as HTMLButtonElement).disabled).toBe(false);
        expect((composer.byLabel('Choose another account') as HTMLButtonElement).disabled).toBe(false);
    });

    test('a refused change of Resume at reset says why', async () => {
        const notices: ChatToast[] = [];

        const composer = await mount({
            info: limited,
            host: { notify: (toast) => void notices.push(toast) },
            actions: {
                configure: async () => {
                    throw new Error('The machine said no');
                }
            }
        });

        const toggle = composer.propsOf('ResumeAtResetToggle', 'Switch') as { onCheckedChange(on: boolean): void };
        toggle.onCheckedChange(false);
        await settle();
        expect(notices).toEqual([{ kind: 'error', title: 'Could not change Resume at reset', description: 'The machine said no' }]);
    });
});

describe('attachments', () => {
    const file = (name: string, type = 'text/plain'): File => new File(['contents'], name, { type });

    test('a dropped file joins the draft and goes out with the send', async () => {
        const composer = await mount();
        const card = composer.page.host.querySelector('[data-takes-drop="all"]')!;
        await composer.fire(card, 'drop', { dataTransfer: { types: ['Files'], files: [file('notes.txt')], getData: () => '' } });
        await settle();
        expect(composer.byLabel('Remove file 1, notes.txt')).not.toBeNull();
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.attachments).toEqual([expect.objectContaining({ name: 'notes.txt', data: btoa('contents') })]);
    });

    test('dropped paths become mentions at the end of the prompt', async () => {
        const composer = await mount();
        await composer.type('Compare');
        const card = composer.page.host.querySelector('[data-takes-drop="all"]')!;
        const data: Record<string, string> = { 'application/x-ruimte-mention': 'src/a.ts src/b.ts' };
        await composer.fire(card, 'drop', { dataTransfer: { types: Object.keys(data), files: [], getData: (type: string) => data[type] ?? '' } });
        expect(composer.text()).toBe('Compare @src/a.ts @src/b.ts ');
        await composer.press('Enter');
        expect(composer.sent[0]?.extras.mentions).toEqual(['src/a.ts', 'src/b.ts']);
    });

    test('a CLI without attachments says so instead of taking the file', async () => {
        const composer = await mount({ capabilities: { attachments: false } });
        const card = composer.page.host.querySelector('[data-takes-drop="all"]')!;
        await composer.fire(card, 'drop', { dataTransfer: { types: ['Files'], files: [file('notes.txt')], getData: () => '' } });
        expect(composer.page.host.querySelector('[role="alert"]')?.textContent).toBe('Claude Code takes no attachments');
        expect(composer.byLabel('Attach files')).toBeNull();
    });

    test('a pasted file becomes an attachment', async () => {
        const composer = await mount();
        await composer.fire(composer.view().contentDOM, 'paste', { clipboardData: { files: [file('shot.png', 'image/png')], getData: () => '' } });
        await settle();
        expect(composer.byLabel('Remove image 1, shot.png')).not.toBeNull();
    });
});

describe('the queue', () => {
    const queued = infoOf({
        activeTurnId: 'turn-1',
        status: 'running',
        running: true,
        queue: [{ id: 'queued', text: 'Later', mentions: ['src/app.ts'], createdAt: 1 }]
    });

    test('Send now sends a queued message ahead of its turn', async () => {
        const composer = await mount({ info: queued });
        await composer.click(composer.byLabel('Send task 1 now')!);
        expect(composer.calls).toEqual([['sendNow', CHAT, 'queued']]);
    });

    test.each([
        ['Send task 1 now', 'sendNow', 'not-connected', { kind: 'error', title: 'Could not send message', description: 'No link' }],
        ['Remove task 1', 'unqueue', 'not-connected', { kind: 'error', title: 'Could not remove message', description: 'No link' }],
        ['Remove task 1', 'unqueue', 'request-not-found', { kind: 'error', title: 'Already sent' }]
    ])('%s says so when %s fails as %s', async (label, action, code, toast) => {
        const toasts: unknown[] = [];

        const composer = await mount({
            info: queued,
            actions: { [action]: async () => Promise.reject(new ChatTransportError(code, 'No link')) },
            host: { notify: (said) => void toasts.push(said) }
        });

        await composer.click(composer.byLabel(label)!);
        await settle();
        expect(toasts).toEqual([toast]);
    });

    test('Edit takes a queued message back into the draft, above what was typed', async () => {
        const composer = await mount({ info: queued });
        await composer.type('Typed');
        await composer.click(composer.byLabel('Edit task 1')!);
        await settle();
        expect(composer.calls).toEqual([['unqueue', CHAT, 'queued']]);
        expect(composer.text()).toBe('Later\n\nTyped');
        expect(readDraft(CHAT).mentions).toEqual(['src/app.ts']);
    });

    describe('on a machine that changes a queued message where it stands', () => {
        const two = infoOf({
            activeTurnId: 'turn-1',
            status: 'running',
            running: true,
            queue: [
                { id: 'first', text: 'First', createdAt: 1 },
                { id: 'second', text: 'Second', createdAt: 2 }
            ]
        });

        const mountEditing = (answer: ChatQueuedMessage | null = { id: 'first', text: 'First, changed', createdAt: 1 }) => {
            const edits: unknown[][] = [];
            const editQueued = async (...args: unknown[]): Promise<ChatQueuedMessage | null> => {
                edits.push(args);

                return answer;
            };

            return mount({ info: two, actions: { editQueued }, host: { useCanEditQueued: () => true, notify: () => undefined } }).then((composer) => ({
                composer,
                edits
            }));
        };

        test('Edit opens the message in its place and Save writes it anew there, then gives back what was typed', async () => {
            const { composer, edits } = await mountEditing();
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            expect(composer.text()).toBe('First');
            expect(composer.page.host.querySelector('[data-editing]')?.textContent).toContain('First');
            expect(composer.byLabel('Save')).not.toBeNull();

            await composer.type(', changed');
            await composer.press('Enter');
            await settle();

            expect(edits).toEqual([[CHAT, 'first', { text: 'First, changed', mentions: [], skills: [], chats: [], attachments: [], references: [] }]]);
            expect(composer.calls).toEqual([]);
            expect(composer.sent).toEqual([]);
            expect(composer.text()).toBe('Typed');
        });

        test('Escape puts back what was typed and changes nothing in the queue', async () => {
            const { composer, edits } = await mountEditing();
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            await composer.press('Escape');

            expect(composer.text()).toBe('Typed');
            expect(edits).toEqual([]);
            expect(composer.calls).toEqual([]);
            expect(composer.page.host.querySelector('[data-editing]')).toBeNull();
        });

        test('a draft set from outside waits under the message that is open', async () => {
            const { composer } = await mountEditing();
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await act(async () => setDraft(CHAT, { ...EMPTY_DRAFT, text: 'From elsewhere' }));
            expect(composer.text()).toBe('First');

            await composer.press('Escape');
            expect(composer.text()).toBe('From elsewhere');
        });

        test.each([
            ['Escape', []],
            ['Enter', ['First']]
        ])('text offered from outside joins the draft under the message that is open, and is there after %s', async (key, saved) => {
            const { composer, edits } = await mountEditing();
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            const focus = spyOn(composer.view(), 'focus');
            await act(async () => offerDraft(CHAT, 'Offered'));

            expect(composer.text()).toBe('First');
            expect(readDraft(CHAT).text).toBe('Typed\n\nOffered');
            expect(notices(composer)).toEqual(['Added to your draft, not to this queued message.']);
            expect(focus).not.toHaveBeenCalled();

            await composer.press(key);
            await settle();
            expect(composer.text()).toBe('Typed\n\nOffered');
            expect(readDraft(CHAT).text).toBe('Typed\n\nOffered');
            expect(edits.map(([, , edit]) => (edit as { text: string }).text)).toEqual(saved);
        });

        test('a message that went out meanwhile keeps the new text in the draft', async () => {
            const { composer } = await mountEditing(null);
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.type(', changed');
            await composer.press('Enter');
            await settle();

            expect(composer.text()).toBe('First, changed');
            expect(composer.sent).toEqual([]);
        });
    });

    describe('and the stash', () => {
        test('a queued message reaches the stash once, after it left the queue, and with what was changed in the draft', async () => {
            emptyShelf();
            const composer = await mount({ info: queued });
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.type(' today');
            await composer.press('s', { metaKey: true, code: 'KeyS' });
            expect(composer.calls).toEqual([['unqueue', CHAT, 'queued']]);
            expect(useStash.getState().prompts.map((prompt) => prompt.text)).toEqual(['Later today']);
            expect(composer.text()).toBe('');
        });

        test('a queued message that went out before it could leave the queue stays out of the draft, so the stash never doubles it', async () => {
            emptyShelf();
            const unqueue = async (): Promise<void> => Promise.reject(new ChatTransportError('request-not-found', 'gone'));
            const composer = await mount({ info: queued, actions: { unqueue }, host: { notify: () => undefined } });
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            expect(composer.text()).toBe('');
            await composer.press('s', { metaKey: true, code: 'KeyS' });
            expect(useStash.getState().prompts).toEqual([]);
        });
    });

    test('Enter on a queued message whose text was all taken away sends nothing', async () => {
        const composer = await mount({ info: queued });
        await composer.click(composer.byLabel('Edit task 1')!);
        await settle();

        await act(async () => {
            const view = composer.view();
            view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' }, userEvent: 'delete' });
        });

        await composer.press('Enter');
        expect(composer.sent).toEqual([]);
    });

    test('an image still being read when a queued message comes back stays in the draft', async () => {
        let release: () => void = () => undefined;
        const unqueue = (): Promise<void> => new Promise((resolve) => (release = resolve));
        const composer = await mount({ info: queued, actions: { unqueue } });
        const readers = holdReads();
        const card = composer.page.host.querySelector('[data-takes-drop="all"]')!;

        await composer.fire(card, 'drop', {
            dataTransfer: { types: ['Files'], files: [new File(['image'], 'shot.png', { type: 'image/png' })], getData: () => '' }
        });

        await composer.click(composer.byLabel('Edit task 1')!);

        // Both land before the composer draws again, so the one that comes back cannot read the other from a render.
        await act(async () => {
            readers[0]!.finish();
            await answered();
            release();
            await answered();
        });

        // The picture keeps the pill it got where it was dropped, under the message that came back above it.
        expect(composer.text()).toBe('Later\n\n[image] ');
        expect(pillsOf(composer.view().state).map((pill) => [pill.upload.name, pill.n])).toEqual([['shot.png', 1]]);
        expect(composer.byLabel('Remove image 1, shot.png')).not.toBeNull();
    });
});

describe('the surface around the text', () => {
    /* Counts the editor taking the focus; linkedom has no focus of its own. */
    const watchFocus = (composer: Mounted): { count: number } => {
        const focus = { count: 0 };

        composer.view().contentDOM.focus = () => {
            focus.count += 1;
        };

        return focus;
    };

    const surfaceOf = (composer: Mounted): HTMLElement =>
        composer.page.host.querySelector('.composer-input')!.parentElement!.parentElement!.parentElement!.parentElement!;

    const press = async (composer: Mounted, target: Element): Promise<Event> => {
        let pressed: Event | null = null;

        target.addEventListener('mousedown', (event) => {
            pressed = event;
        });

        await composer.fire(target, 'mousedown', { button: 0 });

        return pressed!;
    };

    test('a press on its empty space writes at the end of the text', async () => {
        const composer = await mount();
        await composer.type('Hello there');
        await composer.caret(2);
        const focus = watchFocus(composer);
        const event = await press(composer, composer.page.host.querySelector('span.grow')!);
        expect(event.defaultPrevented).toBe(true);
        expect(focus.count).toBe(1);
        expect(composer.view().state.selection.main.head).toBe('Hello there'.length);
    });

    // The editor's own part that places no caret, since linkedom has no layout to place one from.
    test('a press in the editor is left to it', async () => {
        const composer = await mount();
        await composer.type('Hello there');
        await composer.caret(2);
        const focus = watchFocus(composer);
        const event = await press(composer, composer.page.host.querySelector('.cm-announced')!);
        expect(event.defaultPrevented).toBe(false);
        expect(focus.count).toBe(0);
        expect(composer.view().state.selection.main.head).toBe(2);
    });

    test('a press on an action keeps the focus where it is and still runs the action', async () => {
        const composer = await mount();
        await composer.type('Hello');
        await composer.caret(2);
        const focus = watchFocus(composer);
        const send = composer.byLabel('Send')!;
        // The run settings, the menu trigger that holds words rather than one icon like the +.
        const picker = [...composer.page.host.querySelectorAll('[aria-haspopup="menu"]')].find((trigger) => trigger.querySelector('span') !== null)!;
        expect((await press(composer, send)).defaultPrevented).toBe(false);
        expect((await press(composer, picker.querySelector('span')!)).defaultPrevented).toBe(false);
        expect(focus.count).toBe(0);
        expect(composer.view().state.selection.main.head).toBe(2);
        await composer.click(send);
        expect(composer.sent.map((entry) => entry.text)).toEqual(['Hello']);
    });

    test('a control of the host that marks itself as an action is one', async () => {
        const composer = await mount({
            host: { ComposerSlot: () => <span data-composer-action>Playhead</span> }
        });

        const focus = watchFocus(composer);
        const event = await press(composer, composer.page.host.querySelector('[data-composer-action]')!);
        expect(event.defaultPrevented).toBe(false);
        expect(focus.count).toBe(0);
    });

    test("the host's bar stands at the top of the composer's card, above the text, for the chat it is on", async () => {
        const composer = await mount({
            host: { ComposerHeaderSlot: ({ chatId }) => <div data-testid="header">bar of {chatId}</div> }
        });

        // In document order, so the first of the two is the one on top.
        const [first, second] = composer.page.host.querySelectorAll('[data-testid="header"], .composer-input');
        expect(first?.textContent).toBe(`bar of ${CHAT}`);
        expect(second?.classList.contains('composer-input')).toBe(true);
    });

    test("the host's bar hears whether the composer can be written to and whether it has the focus", async () => {
        const Header = ({ disabled, focused }: ComposerHeaderSlotProps) => <div data-testid="header" data-disabled={disabled} data-focused={focused} />;
        const stateOf = async (options: Options): Promise<string> => {
            const composer = await mount({ ...options, host: { ComposerHeaderSlot: Header } });
            const header = composer.page.host.querySelector('[data-testid="header"]');

            return `${header?.getAttribute('data-disabled')} ${header?.getAttribute('data-focused')}`;
        };

        expect(await stateOf({})).toBe('false false');
        expect(await stateOf({ focused: true })).toBe('false true');
        expect(await stateOf({ readOnly: true })).toBe('true false');
    });

    test('a composer that cannot be written to takes no focus and shows no text cursor', async () => {
        const composer = await mount({ disabled: true });
        const focus = watchFocus(composer);
        const event = await press(composer, composer.page.host.querySelector('span.grow')!);
        expect(event.defaultPrevented).toBe(false);
        expect(focus.count).toBe(0);
        expect(surfaceOf(composer).className).not.toContain('cursor-text');
    });

    test('the text cursor shows over the empty space and the text, and not over an action', async () => {
        const composer = await mount();
        const surface = surfaceOf(composer);
        await composer.fire(composer.page.host.querySelector('span.grow')!, 'pointerover', {});
        expect(surface.hasAttribute('data-text-cursor')).toBe(true);
        await composer.fire(composer.byLabel('Send')!, 'pointerover', {});
        expect(surface.hasAttribute('data-text-cursor')).toBe(false);
        await composer.fire(composer.view().contentDOM, 'pointerover', {});
        expect(surface.hasAttribute('data-text-cursor')).toBe(true);
    });
});

describe('the mode of a chat', () => {
    test('a mode picked in the composer changes this chat and leaves the default for new chats alone', async () => {
        rememberChatPreferences({ runtimeMode: 'full-access' });
        const composer = await mount();

        await act(async () => {
            (composer.propsOf('RunSettings')!.onMode as (mode: string) => void)('supervised');
        });

        await settle();
        expect(composer.calls).toContainEqual(['configure', CHAT, { runtimeMode: 'supervised' }]);
        expect(readChatPreferences().runtimeMode).toBe('full-access');
    });
});

describe('a cold prompt cache', () => {
    test('offers compacting by itself once the cache the CLI named expires, and Compact compacts', async () => {
        const start = 1_800_000_000_000;
        jest.useFakeTimers();
        jest.setSystemTime(start);

        cleanups.push(() => {
            jest.useRealTimers();
        });

        const turn = { id: 'turn-1', kind: 'turn', createdAt: start - 60_000, turnId: 'turn-1', state: 'done', endedAt: start - 30_000, costUsd: 0 };

        const composer = await mount({
            capabilities: { compaction: 'prompt' },
            info: infoOf({
                usage: { turns: 3, contextTokens: 150_000, contextWindow: 1_000_000, costUsd: 1, cacheTtlMs: 300_000, cacheExpiresAt: start + 240_000 }
            }),
            items: [turn as ChatThreadItem]
        });

        expect(composer.page.host.textContent).not.toContain('Cache expired');

        await act(async () => {
            jest.advanceTimersByTime(240_000);
        });

        expect(composer.page.host.textContent).toContain('Cache expired');
        const compact = [...composer.page.host.querySelectorAll('button')].find((button) => button.textContent === 'Compact')!;
        await composer.click(compact);
        expect(composer.calls).toContainEqual(['compact', CHAT]);
    });
});

describe('stepping the reasoning effort', () => {
    const thinking: ModelInfo = {
        ...MODEL,
        options: [
            {
                id: 'effort',
                label: 'Reasoning',
                type: 'select',
                defaultChoice: 'medium',
                choices: [
                    { id: 'low', label: 'Low' },
                    { id: 'medium', label: 'Medium' },
                    { id: 'high', label: 'High' }
                ]
            }
        ]
    };

    test('a command of the host raises the effort of the chat on screen one step and says so', async () => {
        const composer = await mount({ model: thinking });
        let reached = false;

        await act(async () => {
            reached = stepEffortFromComposer(`${SCOPE_ID}/${CHAT}`, 'up');
        });

        await settle();
        expect(reached).toBe(true);
        expect(composer.calls).toContainEqual(['configure', CHAT, { selection: { model: 'model', options: { effort: 'high' } } }]);
        expect(composer.page.host.textContent).toContain('Reasoning set to High');
    });

    test('at the end of what the model offers nothing changes, and the composer says why', async () => {
        const composer = await mount({ model: thinking, info: infoOf({ selection: { model: 'model', options: { effort: 'low' } } }) });

        await act(async () => {
            stepEffortFromComposer(`${SCOPE_ID}/${CHAT}`, 'down');
        });

        expect(composer.calls.filter(([name]) => name === 'configure')).toEqual([]);
        expect(composer.page.host.textContent).toContain('Low is the least reasoning Model takes');
    });

    test('a chat with no composer on screen is not reached', () => {
        expect(stepEffortFromComposer(`${SCOPE_ID}/elsewhere`, 'up')).toBe(false);
    });
});

describe('the run settings pill', () => {
    test("names the model with its version but without Claude's name, its reasoning and other knobs after it, then the context and the mode", async () => {
        const model: ModelInfo = {
            ...MODEL,
            name: 'Claude Opus 5.5',
            options: [
                { id: 'fast', type: 'boolean', label: 'Fast', defaultValue: true },
                { id: 'effort', type: 'select', label: 'Reasoning', defaultChoice: 'high', choices: [{ id: 'high', label: 'High' }] }
            ]
        };

        const composer = await mount({ model });
        const pill = [...composer.page.host.querySelectorAll('[aria-haspopup="menu"]')].find((trigger) => trigger.textContent?.includes('Opus'))!;
        expect(pill.textContent).toBe('Opus 5.5HighFast·200K·Ask');
    });

    test('a mode of a newer host reads as set on the machine', async () => {
        const composer = await mount({ info: infoOf({ runtimeMode: 'future-mode' } as Partial<ChatThreadInfo>) });
        const pill = [...composer.page.host.querySelectorAll('[aria-haspopup="menu"]')].find((trigger) => trigger.textContent?.includes('Model'))!;
        expect(pill.textContent).toEndWith('On the machine');
    });

    test("the CLI's only account tints the mark in its own color, and one without a color leaves it as it is", async () => {
        const host = { accents: { all: [{ id: 'teal', color: '#14b8a6' }], featured: [], label: (id: string) => id, current: () => '' } };
        const markOf = (composer: Mounted): HTMLElement | null => composer.page.host.querySelector('[aria-haspopup="menu"] span[style]');

        const tinted = await mount({ host, accounts: { accounts: { claude: { kind: 'claude', color: 'teal' } }, statuses: [] } });
        expect(markOf(tinted)?.getAttribute('style')).toContain('#14b8a6');
        const plain = await mount({ host, accounts: { accounts: { claude: { kind: 'claude' } }, statuses: [] } });
        expect(markOf(plain)).toBeNull();
    });
});

describe('the model menu', () => {
    test('lists the frontier labs, the other providers and the API providers, each by name and apart from the next', async () => {
        const composer = await mount({
            otherProviders: [
                { kind: 'nanogpt', name: 'NanoGPT' },
                { kind: 'grok', name: 'Grok' },
                { kind: 'codex', name: 'Codex' },
                { kind: 'anthropic-claude-api', name: 'Claude API' },
                { kind: 'antigravity', name: 'Antigravity' }
            ]
        });

        const popup = composer.propsOf('RunSettings', 'MenuPopup') as { children: ReactNode };
        // The model list only: the submenus after it draw nothing outside an open menu.
        const [rest] = Children.toArray(popup.children) as Array<ReactElement<{ children: ReactNode[] }>>;
        const drawn = await composer.draw(<Menu.Root>{rest!.props.children[0]}</Menu.Root>);
        const list = drawn.querySelector('[role="group"]')!;
        const sequence = [...list.children].map((node) => (node.getAttribute('role') === 'separator' ? '--' : node.firstElementChild?.textContent));
        expect(sequence).toEqual(['Claude Code', 'Codex', '--', 'Antigravity', 'Grok', '--', 'Claude API', 'NanoGPT']);
    });
});

describe('the context meter', () => {
    /* The Context group of the model menu, drawn on its own, and the ring in the pill. */
    async function meterOf(usage: Partial<ChatThreadInfo['usage']>) {
        const composer = await mount({
            info: infoOf({ usage: { turns: 2, contextTokens: 0, contextWindow: 200_000, costUsd: 0, ...usage } })
        });
        const popup = composer.propsOf('RunSettings', 'MenuPopup') as { children: ReactNode };

        const group = await composer.draw(<Menu.Root>{elementNamed(popup.children, 'ContextUsage')}</Menu.Root>);
        const ring = composer.page.host.querySelector('svg circle[stroke="currentColor"]')!;

        return { group, offset: Number(ring.getAttribute('stroke-dashoffset')), full: Number(ring.getAttribute('stroke-dasharray')) };
    }

    test('after a compaction without a size it says the size comes with the next reply, with an empty ring and no meter', async () => {
        const { group, offset, full } = await meterOf({ contextPending: true });

        expect(group.textContent).toContain('Size known after the next reply');
        expect(group.textContent).not.toContain('0 of');
        expect(group.querySelector('[role="meter"]')).toBeNull();
        expect(offset).toBe(full);
    });

    test('with a size it shows how full the context is', async () => {
        const { group, offset, full } = await meterOf({ contextTokens: 50_000 });

        expect(group.textContent).toContain('of 200');
        expect(group.textContent).not.toContain('Size known after the next reply');
        expect(group.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('25');
        expect(offset).toBeLessThan(full);
    });
});

test('a retained composer restores its caret and undo history after Activity reveal', async () => {
    const composer = await mount();
    await composer.type('Draft words');
    await composer.caret(2);
    await composer.visibility(false);
    await composer.visibility(true);
    expect(composer.text()).toBe('Draft words');
    expect(composer.view().state.selection.main.head).toBe(2);
    await act(async () => {
        expect(undo(composer.view())).toBe(true);
    });
    expect(composer.text()).toBe('');
});

describe('pictures named in the text', () => {
    const picture = (name: string, type = 'image/png'): File => new File(['image'], name, { type });

    const paste = (composer: Mounted, ...files: File[]): Promise<void> =>
        composer.fire(composer.view().contentDOM, 'paste', { clipboardData: { files, getData: () => '' } });

    /* The draft as a person reads it: each pill by the name of its file and its number. */
    const read = (composer: Mounted): string => {
        const text = composer.text();
        let out = '';
        let cursor = 0;

        for (const pill of pillsOf(composer.view().state)) {
            out += `${text.slice(cursor, pill.from)}{${pill.upload.name} ${pill.n}}`;
            cursor = pill.to;
        }

        return out + text.slice(cursor);
    };

    /* The thumbnails of the strip in order, each with what its badges say: its number, and how often it is named past once. */
    const strip = (composer: Mounted): string[][] =>
        [...composer.page.host.querySelectorAll('[draggable="true"][data-image-key]')].map((thumb) =>
            [...thumb.querySelectorAll('span[aria-hidden]')].map((badge) => badge.textContent ?? '')
        );

    const files = (composer: Mounted): string[] => imagesOf(composer.view().state).uploads.map((file) => file.name);
    const notice = (composer: Mounted): string | null => composer.page.host.querySelector('[role="status"] > span, [role="alert"] > span')?.textContent ?? null;
    const button = (composer: Mounted, label: string): HTMLButtonElement | undefined =>
        [...composer.page.host.querySelectorAll('button')].find((entry) => entry.textContent?.startsWith(label));

    const edit = (composer: Mounted, spec: Parameters<EditorView['dispatch']>[0]): Promise<void> => act(async () => composer.view().dispatch(spec));

    /* Deletes a pill the way Backspace behind it does. */
    const backspace = (composer: Mounted, pill: number): Promise<void> => {
        const { from, to } = pillsOf(composer.view().state)[pill]!;

        return edit(composer, { changes: { from, to }, selection: { anchor: from }, userEvent: 'delete.backward' });
    };

    /* Browser storage for the length of a test, so a draft keeps its files across a composer. */
    const withStorage = (quota?: number): void => void cleanups.push(lendLocalStorage(quota).restore);

    describe('putting one in', () => {
        test('a pasted picture gets a pill where the caret is and a thumbnail under its number', async () => {
            const composer = await mount();
            await composer.type('like  and that');
            await composer.caret(5);
            await paste(composer, picture('shot.png'));
            await settle();

            expect(read(composer)).toBe('like {shot.png 1} and that');
            expect(strip(composer)).toEqual([['1']]);
            expect(composer.byLabel('Remove image 1, shot.png')).not.toBeNull();
        });

        test('three pictures in one paste are three pills in the order they came', async () => {
            const composer = await mount();
            await composer.type('compare');
            await paste(composer, picture('a.png'), picture('b.png'), picture('c.png'));
            await settle();

            expect(read(composer)).toBe('compare {a.png 1} {b.png 2} {c.png 3} ');
            expect(strip(composer)).toEqual([['1'], ['2'], ['3']]);
        });

        test('a pill pasted before the others renumbers them, and the strip follows the sentence', async () => {
            const composer = await mount();
            await paste(composer, picture('first.png'));
            await settle();
            await composer.caret(0);
            await paste(composer, picture('second.png'));
            await settle();

            expect(read(composer)).toBe('{second.png 1} {first.png 2} ');
            expect(files(composer)).toEqual(['first.png', 'second.png']);
            expect(strip(composer)).toEqual([['1'], ['2']]);
        });

        test('a dropped picture goes where it was let go of in the text', async () => {
            const composer = await mount();
            await composer.type('before after');
            composer.view().posAtCoords = () => 7;
            const card = composer.page.host.querySelector('[data-takes-drop="all"]')!;

            await composer.fire(card, 'drop', {
                clientX: 40,
                clientY: 12,
                dataTransfer: { types: ['Files'], files: [picture('drop.png')], getData: () => '' }
            });

            await settle();
            expect(read(composer)).toBe('before {drop.png 1} after');
        });

        test('a file that is no picture gets a pill where the caret is and a card under its number', async () => {
            const composer = await mount();
            await composer.type('read  first');
            await composer.caret(5);
            await paste(composer, picture('notes.txt', 'text/plain'));
            await settle();

            expect(read(composer)).toBe('read {notes.txt 1} first');
            expect(composer.text()).toBe('read [file] first');
            expect(files(composer)).toEqual(['notes.txt']);
            expect(strip(composer)).toEqual([['1']]);

            const pill = composer.view().contentDOM.querySelector('[data-chip="file"]')!;
            expect(pill.getAttribute('data-chip-value')).toBe('[File #1]');
            expect(pill.getAttribute('aria-label')).toBe('File 1, notes.txt');
            expect(pill.textContent).toBe('[File #1]File 1');
            expect(pill.querySelector('svg use')?.getAttribute('href')).toBe('#seti-plain-default');
        });

        test('files of any type and pictures in one paste are pills in the order they came, each kind counted apart', async () => {
            const composer = await mount();
            await composer.type('compare');
            await paste(
                composer,
                picture('plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
                picture('a.png'),
                picture('spec.pdf', 'application/pdf'),
                picture('data.bin', 'application/octet-stream')
            );
            await settle();

            expect(read(composer)).toBe('compare {plan.docx 1} {a.png 1} {spec.pdf 2} {data.bin 3} ');
            expect(strip(composer)).toEqual([['1'], ['1'], ['2'], ['3']]);

            const marks = [...composer.view().contentDOM.querySelectorAll('[data-chip="file"] svg use')].map((use) => use.getAttribute('href'));
            expect(marks).toEqual(['#seti-blue-word', '#seti-red-pdf', '#seti-plain-default']);
        });

        test('a long text pasted over a selection becomes a file whose pill takes its place', async () => {
            const composer = await mount();
            await composer.type('keep THIS here');
            await edit(composer, { selection: { anchor: 5, head: 9 } });
            await composer.fire(composer.view().contentDOM, 'paste', {
                clipboardData: { files: [], getData: (type: string) => (type === 'text/plain' ? 'x'.repeat(40 * 1024) : '') }
            });
            await settle();

            expect(read(composer)).toBe('keep {paste-1.txt 1} here');
            expect(files(composer)).toEqual(['paste-1.txt']);
        });

        test('a file named twice says so on its card, and its button names it once more at the caret', async () => {
            const composer = await mount();
            await paste(composer, picture('spec.pdf', 'application/pdf'));
            await settle();
            await composer.type('and again ');
            await composer.click(composer.byLabel('Name file 1, spec.pdf, in the text')!);
            await settle();

            expect(read(composer)).toBe('{spec.pdf 1} and again {spec.pdf 1} ');
            expect(strip(composer)).toEqual([['1', '2×']]);
            expect(files(composer)).toEqual(['spec.pdf']);
        });

        test('a read that fails leaves what was selected and says so', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('keep THIS here');
            await edit(composer, { selection: { anchor: 5, head: 9 } });
            await paste(composer, picture('broken.png'));
            expect(composer.text()).toBe('keep THIS here');

            await act(async () => readers[0]!.fail());
            await settle();

            expect(composer.text()).toBe('keep THIS here');
            expect(files(composer)).toEqual([]);
            expect(notice(composer)).toBe('Could not read that file');
        });

        test('the undo key while a paste is still being read takes back only that paste, and the late read is dropped', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('typed before');
            await paste(composer, picture('late.png'));
            await composer.press('z', { metaKey: true });
            expect(composer.text()).toBe('typed before');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.text()).toBe('typed before');
            expect(files(composer)).toEqual([]);
            // With nothing being read, the same key is the editor's own undo again.
            await act(async () => void undo(composer.view()));
            expect(composer.text()).toBe('');
        });

        test('a send waits for a picture that is still being read, and goes once it is in', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('look at');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');
            expect(composer.sent).toEqual([]);

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent.map((entry) => [entry.text, entry.extras.attachments?.map((file) => file.name)])).toEqual([
                ['look at [Image #1]', ['slow.png']]
            ]);
        });

        test('files being read count toward the limit of a message', async () => {
            const readers = holdReads();
            const composer = await mount();
            await paste(composer, ...Array.from({ length: 8 }, (_, i) => picture(`held-${i}.png`)));
            await paste(composer, picture('one-too-many.png'));

            expect(notice(composer)).toBe('one-too-many.png: At most 8 files per message');
            expect(readers.length).toBe(8);
        });
    });

    describe('naming one once more', () => {
        test('the button on its thumbnail puts another pill at the caret, and the thumbnail says twice', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            await composer.type('and again');
            await composer.click(composer.byLabel('Name image 1, a.png, in the text')!);

            expect(read(composer)).toBe('{a.png 1} and again {a.png 1} ');
            expect(strip(composer)).toEqual([['1', '2×']]);
            expect(files(composer)).toEqual(['a.png']);
        });

        test('its thumbnail dragged into the text names it where it was let go of', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            await composer.type('then here');
            const data = new Map<string, string>();
            const transfer = {
                types: [] as string[],
                files: [],
                setData: (type: string, value: string) => void data.set(type, value),
                getData: (type: string) => data.get(type) ?? '',
                effectAllowed: ''
            };

            await composer.fire(composer.page.host.querySelector('[draggable="true"][data-image-key]')!, 'dragstart', { dataTransfer: transfer });
            transfer.types = [...data.keys()];
            composer.view().posAtCoords = () => composer.text().length;
            await composer.fire(composer.page.host.querySelector('[data-takes-drop="all"]')!, 'drop', { clientX: 1, clientY: 1, dataTransfer: transfer });

            expect(read(composer)).toBe('{a.png 1} then here {a.png 1} ');
        });

        test('a copy of its pill reads as the label outside the draft and is the same picture inside it', async () => {
            const composer = await mount();
            await composer.type('see ');
            await paste(composer, picture('a.png'));
            await settle();
            const pill = pillsOf(composer.view().state)[0]!;
            const data = new Map<string, string>();
            const clipboardData = {
                files: [],
                setData: (type: string, value: string) => void data.set(type, value),
                getData: (type: string) => data.get(type) ?? ''
            };

            await edit(composer, { selection: { anchor: 0, head: pill.to } });
            await composer.fire(composer.view().contentDOM, 'copy', { clipboardData });
            expect(data.get('text/plain')).toBe('see [Image #1]');

            await composer.caret(composer.text().length);
            await composer.fire(composer.view().contentDOM, 'paste', { clipboardData });

            expect(read(composer)).toBe('see {a.png 1} see {a.png 1}');
            expect(strip(composer)).toEqual([['1', '2×']]);
        });
    });

    describe('two files of one name', () => {
        test('each has buttons and a picture that say which of the two they are', async () => {
            const composer = await mount();
            await paste(
                composer,
                picture('screenshot.png'),
                picture('screenshot.png'),
                picture('offer.pdf', 'application/pdf'),
                picture('offer.pdf', 'application/pdf')
            );
            await settle();

            const cards = [...composer.page.host.querySelectorAll('[draggable="true"][data-image-key]')];
            const labels = cards.flatMap((card) => [...card.querySelectorAll('button[aria-label]')].map((entry) => entry.getAttribute('aria-label')));

            expect(labels).toEqual([
                'Name image 1, screenshot.png, in the text',
                'Remove image 1, screenshot.png',
                'Name image 2, screenshot.png, in the text',
                'Remove image 2, screenshot.png',
                'Name file 1, offer.pdf, in the text',
                'Remove file 1, offer.pdf',
                'Name file 2, offer.pdf, in the text',
                'Remove file 2, offer.pdf'
            ]);

            // The number on a card is drawn for the eye alone, so what is heard says it too.
            const heard = cards.map((card) => {
                const drawn = card.querySelector('[role="img"], img');

                return drawn?.getAttribute('aria-label') ?? drawn?.getAttribute('alt') ?? card.querySelector('.sr-only')?.textContent;
            });
            expect(heard).toEqual(['Image 1, screenshot.png', 'Image 2, screenshot.png', 'File 1', 'File 2']);
        });

        test('the cross of the second takes the second, and the button of the first names the first', async () => {
            const composer = await mount();
            await paste(composer, picture('screenshot.png'), picture('screenshot.png'));
            await settle();
            await composer.click(composer.byLabel('Name image 1, screenshot.png, in the text')!);
            expect(pillsOf(composer.view().state).map((pill) => pill.n)).toEqual([1, 2, 1]);

            await composer.click(composer.byLabel('Remove image 2, screenshot.png')!);
            expect(pillsOf(composer.view().state).map((pill) => pill.n)).toEqual([1, 1]);
            expect(files(composer)).toEqual(['screenshot.png']);
        });
    });

    describe('taking one out', () => {
        test('the pill deleted takes the picture, a notice offers the way back, and its button brings both back', async () => {
            const composer = await mount();
            await composer.type('like ');
            await paste(composer, picture('a.png'), picture('b.png'));
            await settle();
            await backspace(composer, 1);

            expect(read(composer)).toBe('like {a.png 1}  ');
            expect(files(composer)).toEqual(['a.png']);
            expect(notice(composer)).toBe('Removed image 2');

            await composer.click(button(composer, 'Undo')!);
            expect(read(composer)).toBe('like {a.png 1} {b.png 2} ');
            expect(strip(composer)).toEqual([['1'], ['2']]);
            expect(button(composer, 'Undo')).toBeUndefined();
        });

        test('the editor undo key is the same step as the button, and a redo takes it out again', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            await backspace(composer, 0);
            expect(files(composer)).toEqual([]);

            await act(async () => void undo(composer.view()));
            expect(read(composer)).toBe('{a.png 1} ');
            expect(button(composer, 'Undo')).toBeUndefined();

            await act(async () => void redo(composer.view()));
            expect(files(composer)).toEqual([]);
        });

        test('one pill of two leaves the picture and says how often it is still named', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            await composer.click(composer.byLabel('Name image 1, a.png, in the text')!);
            await backspace(composer, 1);

            expect(files(composer)).toEqual(['a.png']);
            expect(strip(composer)).toEqual([['1']]);
            expect(notice(composer)).toBe('Image 1 is still named once in the text');
            expect(button(composer, 'Undo')).toBeUndefined();
        });

        test('the cross on a thumbnail named twice takes both pills in one step, and an undo brings both back', async () => {
            const composer = await mount();
            await composer.type('compare ');
            await paste(composer, picture('a.png'));
            await settle();
            await composer.type('with ');
            await composer.click(composer.byLabel('Name image 1, a.png, in the text')!);
            expect(read(composer)).toBe('compare {a.png 1} with {a.png 1} ');

            await composer.click(composer.byLabel('Remove image 1, a.png')!);
            expect(composer.text()).toBe('compare with ');
            expect(files(composer)).toEqual([]);
            expect(strip(composer)).toEqual([]);
            expect(notice(composer)).toBe('Removed image 1 and its 2 places in the text');

            await composer.click(button(composer, 'Undo')!);
            expect(read(composer)).toBe('compare {a.png 1} with {a.png 1} ');
            expect(strip(composer)).toEqual([['1', '2×']]);
        });

        test('the next edit closes the offer to undo', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            await backspace(composer, 0);
            expect(button(composer, 'Undo')).toBeDefined();

            await composer.type('on');
            expect(button(composer, 'Undo')).toBeUndefined();
        });

        test('a file that is no picture leaves by its cross with its pill and comes back by the same undo', async () => {
            const composer = await mount();
            await composer.type('read ');
            await paste(composer, picture('notes.txt', 'text/plain'));
            await settle();
            await composer.click(composer.byLabel('Remove file 1, notes.txt')!);

            expect(files(composer)).toEqual([]);
            expect(composer.text()).toBe('read ');
            expect(notice(composer)).toBe('Removed file 1 and its place in the text');
            await composer.click(button(composer, 'Undo')!);
            expect(files(composer)).toEqual(['notes.txt']);
            expect(read(composer)).toBe('read {notes.txt 1} ');
        });

        test('deleting the pill of a file takes the file, and the undo key brings both back', async () => {
            const composer = await mount();
            await composer.type('read ');
            await paste(composer, picture('notes.txt', 'text/plain'));
            await settle();
            await backspace(composer, 0);

            expect(files(composer)).toEqual([]);
            expect(strip(composer)).toEqual([]);
            expect(notice(composer)).toBe('Removed file 1');

            await act(async () => {
                expect(undo(composer.view())).toBe(true);
            });
            expect(read(composer)).toBe('read {notes.txt 1} ');
            expect(strip(composer)).toEqual([['1']]);
        });
    });

    describe('the pointer on one', () => {
        test('on a thumbnail lights its pills, and off it they go dark again', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'), picture('b.png'));
            await settle();
            const [first] = composer.page.host.querySelectorAll('[draggable="true"][data-image-key]');
            const lit = (): number => composer.view().contentDOM.querySelectorAll('[data-chip="image"][data-lit]').length;

            await composer.fire(first!, 'mouseover', { relatedTarget: null });
            await settle();
            expect(lit()).toBe(1);

            await composer.fire(first!, 'mouseout', { relatedTarget: null });
            await settle();
            expect(lit()).toBe(0);
        });

        test('on the card of a file lights its pills and the card, and on a pill lights the card', async () => {
            const composer = await mount();
            await paste(composer, picture('spec.pdf', 'application/pdf'), picture('a.png'));
            await settle();
            const [card] = composer.page.host.querySelectorAll('[draggable="true"][data-image-key]');
            const litPills = (): number => composer.view().contentDOM.querySelectorAll('[data-chip="file"][data-lit]').length;
            const litCards = (): number => composer.page.host.querySelectorAll('[draggable="true"][data-image-key] [data-lit]').length;

            await composer.fire(card!, 'mouseover', { relatedTarget: null });
            await settle();
            expect(litPills()).toBe(1);
            expect(litCards()).toBe(1);
            expect(composer.view().contentDOM.querySelectorAll('[data-chip="image"][data-lit]').length).toBe(0);

            await composer.fire(card!, 'mouseout', { relatedTarget: null });
            await settle();
            expect(litPills()).toBe(0);
            expect(litCards()).toBe(0);
        });
    });

    describe('what leaves', () => {
        test('a pill on a first line indented as code is drawn as its label and leaves as code, indentation and all', async () => {
            const composer = await mount();
            await composer.type('    ');
            await paste(composer, picture('b.pdf', 'application/pdf'));
            await settle();
            await composer.caret(composer.text().length);
            await composer.type('\n\nsee ');
            await paste(composer, picture('a.pdf', 'application/pdf'));
            await settle();

            // In code the label is text and no mention, so the file under it counts after the one the sentence names.
            expect(pillsOf(composer.view().state).map((pill) => [pill.upload.name, pill.n, pill.pill])).toEqual([
                ['b.pdf', 2, false],
                ['a.pdf', 1, true]
            ]);

            await composer.press('Enter');
            // Trimmed, this read `[File #2]` at the start of a sentence: a mention to everyone but the composer that sent it.
            expect(composer.sent[0]!.text).toBe('    [File #2] \n\nsee [File #1]');
            expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(['a.pdf', 'b.pdf']);
        });
        test('pills go out as labels with the named pictures first, and no key or placeholder with them', async () => {
            const composer = await mount();
            await paste(composer, picture('first.png'), picture('notes.txt', 'text/plain'));
            await settle();
            await composer.caret(0);
            await paste(composer, picture('second.png'));
            await settle();
            await composer.caret(composer.text().length);
            await composer.type('done ');
            const keys = imagesOf(composer.view().state).refs.map((ref) => ref.key);
            await composer.press('Enter');

            expect(composer.sent[0]!.text).toBe('[Image #1] [Image #2] [File #1] done');
            expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(['second.png', 'first.png', 'notes.txt']);

            const sent = JSON.stringify(composer.sent);
            expect(sent).not.toContain('[image]');
            expect(sent).not.toContain('[file]');
            expect(Object.keys(composer.sent[0]!.extras).sort()).toEqual(['attachments', 'chats', 'delivery', 'mentions', 'quotes', 'references', 'skills']);
            expect(composer.sent[0]!.extras.attachments?.every((file) => Object.keys(file).sort().join() === 'data,mime,name')).toBe(true);

            for (const key of keys) {
                expect(sent).not.toContain(key);
            }
        });

        test('a draft put on the shelf keeps the labels a person can read', async () => {
            emptyShelf();
            const composer = await mount();
            await composer.type('see ');
            await paste(composer, picture('a.png'));
            await settle();
            await composer.press('s', { metaKey: true, code: 'KeyS' });

            expect(useStash.getState().prompts.map((prompt) => [prompt.text, prompt.attachments.map((file) => file.name)])).toEqual([
                ['see [Image #1] ', ['a.png']]
            ]);
            expect(composer.text()).toBe('');
        });
    });

    describe('text that comes from outside the editor', () => {
        test('an offered text goes under the draft, leaves its pills, and a label in it is only text', async () => {
            const composer = await mount();
            await composer.type('see ');
            await paste(composer, picture('a.png'));
            await settle();
            await act(async () => offerDraft(CHAT, 'Compare with [Image #1]'));

            expect(read(composer)).toBe('see {a.png 1}\n\nCompare with [Image #1]');
            expect(strip(composer)).toEqual([['1']]);
        });

        test('a draft set from outside takes the place of what the box holds, and only what is typed after it is heard', async () => {
            const composer = await mount();
            await composer.type('old ');
            const heard: string[] = [];
            const stop = listenDrafts((_, draft) => heard.push(draft.text));
            await act(async () => setDraft(CHAT, { ...EMPTY_DRAFT, text: 'From elsewhere' }));
            await settle();

            expect(composer.text()).toBe('From elsewhere');
            expect(readDraft(CHAT).text).toBe('From elsewhere');
            expect(heard).toEqual([]);

            await composer.type('!');
            stop();
            expect(heard).toEqual([composer.text()]);
        });

        test('a stashed prompt put back names nothing, and the picture the draft held keeps its pill', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();

            await act(async () => {
                (composer.propsOf('ComposerControls')!.onRestore as (prompt: StashedPrompt) => void)(stashed('Earlier: [Image #1]'));
            });

            expect(read(composer)).toBe('{a.png 1}\n\nEarlier: [Image #1]');
            expect(files(composer)).toEqual(['a.png']);
            expect(strip(composer)).toEqual([['1']]);
        });

        test('a recalled prompt names nothing either', async () => {
            const items = [{ id: 'one', kind: 'user', turnId: 'turn-1', createdAt: 1, text: 'What is on [Image #1]?' }] as ChatThreadItem[];
            const composer = await mount({ items });
            await composer.press('ArrowUp');

            expect(read(composer)).toBe('What is on [Image #1]?');
            expect(pillsOf(composer.view().state)).toEqual([]);
        });

        describe('a recalled prompt that was sent with files', () => {
            const items = [
                {
                    id: 'one',
                    kind: 'user',
                    turnId: 'turn-1',
                    createdAt: 1,
                    text: 'What is in [Image #1] and [File #1]?',
                    attachments: [
                        { id: 'att-1', name: 'shot.png', mime: 'image/png', size: 5, path: '/tmp/shot.png' },
                        { id: 'att-2', name: 'notes.txt', mime: 'text/plain', size: 4, path: '/tmp/notes.txt' }
                    ]
                }
            ] as ChatThreadItem[];

            test('comes back with its files as pills, and goes out as it went the first time', async () => {
                const asked: string[] = [];

                const attachments = {
                    useUrl: () => ({ url: null, failure: null }),
                    read: async (_scope: string, _chat: string, id: string) => {
                        asked.push(id);

                        return new Blob(['bytes']);
                    }
                } as unknown as ChatHost['attachments'];

                const composer = await mount({ items, host: { attachments } });
                await composer.press('ArrowUp');
                await settle();

                expect(read(composer)).toBe('What is in {shot.png 1} and {notes.txt 1}?');
                expect(files(composer)).toEqual(['shot.png', 'notes.txt']);
                expect(asked).toEqual(['att-1', 'att-2']);

                await composer.press('Enter');
                expect(composer.sent[0]!.text).toBe('What is in [Image #1] and [File #1]?');
                expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(['shot.png', 'notes.txt']);
            });

            test('reads its labels as words when its files cannot be read back, and Escape puts the box back', async () => {
                const attachments = {
                    useUrl: () => ({ url: null, failure: null }),
                    read: async () => Promise.reject(new Error('gone'))
                } as unknown as ChatHost['attachments'];
                const composer = await mount({ items, host: { attachments } });
                await composer.press('ArrowUp');
                await settle();

                expect(read(composer)).toBe('What is in Image 1 and File 1?');
                expect(files(composer)).toEqual([]);

                await composer.press('Escape');
                expect(composer.text()).toBe('');
            });

            test('leaves the box alone when its files come back after a person typed on', async () => {
                let release = (): void => undefined;

                const attachments = {
                    useUrl: () => ({ url: null, failure: null }),
                    read: () => new Promise<Blob>((resolve) => (release = () => resolve(new Blob(['bytes']))))
                } as unknown as ChatHost['attachments'];

                const composer = await mount({ items, host: { attachments } });
                await composer.press('ArrowUp');
                expect(read(composer)).toBe('What is in Image 1 and File 1?');

                await composer.type(' Again');
                release();
                await settle();

                expect(read(composer)).toBe('What is in Image 1 and File 1? Again');
                expect(files(composer)).toEqual([]);
            });
        });

        test('a pick from a menu changes the text around a pill and leaves the pill', async () => {
            const searchFiles = async (): Promise<string[]> => ['src/app.ts'];
            const composer = await mount({ host: { searchFiles } });
            await paste(composer, picture('a.png'));
            await settle();
            await composer.type('in @');
            await settle();
            await composer.press('Enter');

            expect(read(composer)).toBe('{a.png 1} in @src/app.ts ');
        });

        test('a draft read from storage draws its pills on the files it kept, and a composer that opens on it sends the same', async () => {
            withStorage();
            const composer = await mount();
            await composer.type('see ');
            await paste(composer, picture('kept.png'));
            await settle();
            await composer.remount();

            expect(read(composer)).toBe('see {kept.png 1} ');
            expect(strip(composer)).toEqual([['1']]);
            await composer.press('Enter');
            expect(composer.sent[0]!.text).toBe('see [Image #1]');
        });

        test('a file storage has no room for stays while the page lives, and the box says it ends with the page', async () => {
            const kept = 'No room to save this file. You lose it when you reload or close this window.';
            withStorage(400);
            const composer = await mount();
            const big = new File(['x'.repeat(600)], 'big.png', { type: 'image/png' });
            await composer.type('see ');
            await paste(composer, big);
            await settle();
            await act(async () => void readDraft(CHAT));
            expect(notices(composer)).toEqual([kept]);

            await composer.remount();
            expect(read(composer)).toBe('see {big.png 1} ');
            expect(notices(composer)).toEqual([kept]);

            await composer.press('Enter');
            expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(['big.png']);
            expect(notices(composer)).toEqual([]);
        });

        test('a queued message whose label stood in indented code is sent again as it was, twice over', async () => {
            const queue = [
                {
                    id: 'queued',
                    text: '    [File #2]',
                    attachments: [
                        { id: 'att-1', name: 'a.txt', mime: 'text/plain', size: 5, path: '/tmp/a.txt' },
                        { id: 'att-2', name: 'b.txt', mime: 'text/plain', size: 5, path: '/tmp/b.txt' }
                    ],
                    createdAt: 1
                }
            ];

            const queued = infoOf({ activeTurnId: 'turn-1', status: 'running', running: true, queue });
            const attachments = {
                useUrl: () => ({ url: null, failure: null }),
                read: async () => new Blob(['text'], { type: 'text/plain' })
            } as unknown as ChatHost['attachments'];
            const composer = await mount({ info: queued, host: { attachments } });

            // Round one came from another send; each round here takes the message back and sends it on.
            for (const round of [1, 2]) {
                await composer.click(composer.byLabel('Edit task 1')!);
                await settle();
                expect(composer.text()).toBe('    [File #2]');
                expect(pillsOf(composer.view().state)).toEqual([]);

                await composer.press('Enter');
                await settle();
                expect(composer.sent).toHaveLength(round);
                // Trimmed, the label stood at the start of a sentence, and whoever read the message took it for the second file.
                expect(composer.sent[round - 1]!.text).toBe('    [File #2]');
                expect(composer.sent[round - 1]!.extras.attachments?.map((file) => file.name)).toEqual(['a.txt', 'b.txt']);
            }
        });

        test('a queued message taken back names its own pictures, and two that each said image 1 read 1 and 2', async () => {
            const queued = infoOf({
                activeTurnId: 'turn-1',
                status: 'running',
                running: true,
                queue: [
                    {
                        id: 'queued',
                        text: 'first [Image #1]',
                        attachments: [{ id: 'att-1', name: 'queued.png', mime: 'image/png', size: 5, path: '/tmp/queued.png' }],
                        createdAt: 1
                    }
                ]
            });

            const attachments = {
                useUrl: () => ({ url: null, failure: null }),
                read: async () => new Blob(['image'], { type: 'image/png' })
            } as unknown as ChatHost['attachments'];
            const composer = await mount({ info: queued, host: { attachments } });
            await composer.type('then ');
            await paste(composer, picture('typed.png'));
            await settle();
            expect(read(composer)).toBe('then {typed.png 1} ');

            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            expect(read(composer)).toBe('first {queued.png 1}\n\nthen {typed.png 2} ');
            await composer.press('Enter');
            expect(composer.sent[0]!.text).toBe('first [Image #1]\n\nthen [Image #2]');
            expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(['queued.png', 'typed.png']);
        });
    });

    describe('a queued message changed where it stands', () => {
        test('opens with its own pictures as pills, and goes back as labels with them', async () => {
            const queued = infoOf({
                activeTurnId: 'turn-1',
                status: 'running',
                running: true,
                queue: [
                    {
                        id: 'queued',
                        text: 'see [Image #2] before [Image #1]',
                        attachments: [
                            { id: 'att-1', name: 'one.png', mime: 'image/png', size: 5, path: '/tmp/one.png' },
                            { id: 'att-2', name: 'two.png', mime: 'image/png', size: 5, path: '/tmp/two.png' }
                        ],
                        createdAt: 1
                    }
                ]
            });

            const edits: unknown[][] = [];
            const editQueued = async (...args: unknown[]): Promise<ChatQueuedMessage | null> => {
                edits.push(args);

                return { id: 'queued', text: 'saved', createdAt: 1 };
            };

            const attachments = {
                useUrl: () => ({ url: null, failure: null }),
                read: async () => new Blob(['image'], { type: 'image/png' })
            } as unknown as ChatHost['attachments'];
            const composer = await mount({
                info: queued,
                actions: { editQueued },
                host: { attachments, useCanEditQueued: () => true, notify: () => undefined }
            });
            await composer.type('typed before');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            expect(read(composer)).toBe('see {two.png 1} before {one.png 2}');
            expect(strip(composer)).toEqual([['1'], ['2']]);

            await composer.press('Enter');
            await settle();

            const [, , edit] = edits[0] as [string, string, { text: string; attachments: Array<{ name: string }> }];
            expect(edit.text).toBe('see [Image #1] before [Image #2]');
            expect(edit.attachments.map((file) => file.name)).toEqual(['two.png', 'one.png']);
            expect(composer.text()).toBe('typed before');
            expect(strip(composer)).toEqual([]);
        });
    });

    describe('a send the host did not take', () => {
        test('puts the text, the pills and the pictures back, and sends nothing again', async () => {
            const composer = await mount({ onSend: async () => false });
            await composer.type('like ');
            await paste(composer, picture('a.png'), picture('b.png'));
            await settle();
            await composer.press('Enter');
            await settle();

            expect(read(composer)).toBe('like {a.png 1} {b.png 2} ');
            expect(strip(composer)).toEqual([['1'], ['2']]);
            expect(notice(composer)).toBe('Not sent. Your message is back in the box.');
            expect(composer.sent.length).toBe(1);
        });

        test.each(['not-connected', 'invalid-request'])('a send that fails as %s did not arrive, and does the same', async (code) => {
            const composer = await mount({ onSend: () => Promise.reject(new ChatTransportError(code, 'refused')) });
            await composer.type('keep me');
            await composer.press('Enter');
            await settle();

            expect(composer.text()).toBe('keep me');
            expect(notice(composer)).toBe('Not sent. Your message is back in the box.');
        });

        test('the outcome by name does what the older answer does: refused comes back', async () => {
            const composer = await mount({ onSend: async () => 'refused' as const });
            await composer.type('keep me');
            await composer.press('Enter');
            await settle();

            expect(composer.text()).toBe('keep me');
            expect(notice(composer)).toBe('Not sent. Your message is back in the box.');
        });

        test('the outcome by name does what the older answer does: sent leaves the box empty', async () => {
            const composer = await mount({ onSend: async () => 'sent' as const });
            await composer.type('gone');
            await composer.press('Enter');
            await settle();

            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([]);
        });

        test('what was typed while it was on its way stays, under the message that came back', async () => {
            let answer: (taken: boolean) => void = () => undefined;
            const composer = await mount({ onSend: () => new Promise<boolean>((resolve) => (answer = resolve)) });
            await composer.type('sent ');
            await paste(composer, picture('a.png'));
            await settle();
            await composer.press('Enter');
            expect(composer.text()).toBe('');

            await composer.type('typed since ');
            await paste(composer, picture('b.png'));
            await settle();
            await act(async () => answer(false));
            await settle();

            expect(read(composer)).toBe('sent {a.png 1}\n\ntyped since {b.png 2} ');
        });

        test('a send the host took leaves the box as it is', async () => {
            const composer = await mount({ onSend: async () => true });
            await composer.type('gone');
            await composer.press('Enter');
            await settle();

            expect(composer.text()).toBe('');
            expect(notice(composer)).toBeNull();
        });

        test('eight files that no longer fit beside one added since are kept apart and offered until they fit', async () => {
            let answer: (taken: boolean) => void = () => undefined;
            const composer = await mount({ onSend: () => new Promise<boolean>((resolve) => (answer = resolve)) });
            const eight = Array.from({ length: 8 }, (_, i) => picture(`sent-${i}.png`));
            await paste(composer, ...eight);
            await settle();
            await composer.press('Enter');
            expect(composer.text()).toBe('');

            await composer.type('meanwhile ');
            await paste(composer, picture('added.png'));
            await settle();
            await act(async () => answer(false));
            await settle();

            // Nothing was merged and nothing was lost: the draft is what was typed since, and the message waits.
            expect(read(composer)).toBe('meanwhile {added.png 1} ');
            expect(notice(composer)).toBe('Not sent. Its files do not fit beside the ones added since.');

            await composer.click(button(composer, 'Put back')!);
            expect(notice(composer)).toBe('Take 1 file out first to put the message back');
            expect(files(composer)).toEqual(['added.png']);

            // The offer stands through whatever else the box has to say.
            await composer.click(composer.byLabel('Remove image 1, added.png')!);
            expect(notices(composer)).toEqual(['Take 1 file out first to put the message back', 'Removed image 1 and its place in the text']);
            await composer.click(button(composer, 'Put back')!);
            await settle();

            expect(notices(composer)).toEqual(['Not sent. Your message is back in the box.']);

            expect(files(composer)).toEqual(eight.map((file) => file.name));
            expect(pillsOf(composer.view().state).map((pill) => pill.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
            expect(composer.text().endsWith('\n\nmeanwhile ')).toBe(true);
            expect(composer.sent.length).toBe(1);
        });
    });

    describe('a send whose answer never came', () => {
        const MAYBE_SENT = 'This message may already be sent. Check the conversation before you put it back.';
        const MAYBE_QUEUED = 'This message may still be in the queue. Check the queue before you put it back.';

        const lost: Array<[string, Options['onSend']]> = [
            ['the host says so', async () => 'uncertain' as const],
            ['the link dropped before the answer', () => Promise.reject(new ChatTransportError('disconnected', 'The link closed before the answer came'))],
            ['it failed without saying how', () => Promise.reject(new Error('timeout'))]
        ];

        for (const [name, onSend] of lost) {
            test(`waits beside an empty box when ${name}, and is neither called unsent nor sent again`, async () => {
                const composer = await mount({ onSend });
                await composer.type('like ');
                await paste(composer, picture('a.png'), picture('report.pdf', 'application/pdf'));
                await settle();
                await composer.press('Enter');
                await settle();

                // The machine may hold the message already: the box stays empty, so Enter sends nothing a second time.
                expect(composer.text()).toBe('');
                expect(files(composer)).toEqual([]);
                expect(notices(composer)).toEqual([MAYBE_SENT]);
                await composer.press('Enter');
                await settle();
                expect(composer.sent).toHaveLength(1);

                // The copy is whole, and only a person brings it back.
                await composer.click(button(composer, 'Put back')!);
                await settle();
                expect(read(composer)).toBe('like {a.png 1} {report.pdf 1} ');
                expect(files(composer)).toEqual(['a.png', 'report.pdf']);
                expect(notices(composer)).toEqual([]);
                expect(composer.sent).toHaveLength(1);
            });
        }

        test('stays beside the box through what was typed since, which it joins once a person asks', async () => {
            let answer: (outcome: 'uncertain') => void = () => undefined;
            const composer = await mount({ onSend: () => new Promise<'uncertain'>((resolve) => (answer = resolve)) });
            await composer.type('first');
            await composer.press('Enter');
            await composer.type('typed since');
            await act(async () => answer('uncertain'));
            await settle();

            expect(composer.text()).toBe('typed since');
            expect(notices(composer)).toEqual([MAYBE_SENT]);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('first\n\ntyped since');
        });

        test('waits for the next composer of the chat when the one that sent it is gone', async () => {
            let answer: (outcome: 'uncertain') => void = () => undefined;
            const composer = await mount({ onSend: () => new Promise<'uncertain'>((resolve) => (answer = resolve)) });
            await composer.type('first');
            await composer.press('Enter');
            await composer.remount(() => answer('uncertain'));
            await settle();

            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([MAYBE_SENT]);
        });

        const queuedInfo = infoOf({
            activeTurnId: 'turn-1',
            status: 'running',
            running: true,
            queue: [{ id: 'queued', text: 'Later [Image #1]', createdAt: 1 }]
        });

        test('a message taken out of the queue without an answer is kept beside the box, since the machine may have let go of it', async () => {
            const unqueue = (): Promise<void> => Promise.reject(new ChatTransportError('disconnected', 'The link closed before the answer came'));
            const composer = await mount({ info: queuedInfo, actions: { unqueue }, host: { notify: () => undefined } });
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            expect(composer.text()).toBe('Typed');
            expect(notices(composer)).toEqual([MAYBE_QUEUED]);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('Later [Image #1]\n\nTyped');
        });

        test('a message the machine refuses to take out of the queue stays there, and nothing waits beside the box', async () => {
            const said: ChatToast[] = [];
            const unqueue = (): Promise<void> => Promise.reject(new ChatTransportError('forbidden', 'Not yours'));
            const composer = await mount({ info: queuedInfo, actions: { unqueue }, host: { notify: (toast) => void said.push(toast) } });
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([]);
            expect(said).toHaveLength(1);
        });

        test('a change to a queued message that got no answer waits beside the box, where sending it would queue it twice', async () => {
            const { edits, options } = editingInPlace(new ChatTransportError('disconnected', 'The link closed before the answer came'));
            const toasts: ChatToast[] = [];
            const composer = await mount({ ...options, host: { ...options.host, notify: (toast) => void toasts.push(toast) } });
            await composer.type('before');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed');
            await composer.press('Enter');
            await settle();

            // What the box held before is back; the change may be saved on the machine, so it waits and is not in the box.
            expect(edits).toHaveLength(1);
            expect(composer.text()).toBe('before');
            expect(notices(composer)).toEqual([MAYBE_QUEUED]);
            expect(composer.sent).toHaveLength(0);
            // No toast says the change could not be saved while this line says it may have been.
            expect(toasts).toEqual([]);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('OTHER changed\n\nbefore');
        });
    });

    describe('a change to a queued message that the machine refused', () => {
        test('says it could not be saved, and puts the change back in the box above what it held', async () => {
            const { edits, options } = editingInPlace(new ChatTransportError('invalid-request', 'Too long'));
            const toasts: ChatToast[] = [];
            const composer = await mount({ ...options, host: { ...options.host, notify: (toast) => void toasts.push(toast) } });
            await composer.type('before');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed');
            await composer.press('Enter');
            await settle();

            expect(edits).toHaveLength(1);
            expect(toasts).toEqual([{ kind: 'error', title: 'Could not edit message', description: 'Too long' }]);
            expect(composer.text()).toBe('OTHER changed\n\nbefore');
            expect(notices(composer)).toEqual([]);
        });
    });

    /* A queue with one message that waits, on a machine that changes a queued message where it stands. */
    const editableQueue = (editQueued: (...args: unknown[]) => Promise<ChatQueuedMessage | null>): Options => ({
        info: infoOf({ activeTurnId: 'turn-1', status: 'running', running: true, queue: [{ id: 'queued', text: 'OTHER', createdAt: 1 }] }),
        actions: { editQueued },
        host: { useCanEditQueued: () => true, notify: () => undefined }
    });

    const editingInPlace = (answer: ChatQueuedMessage | null | Error) => {
        const edits: unknown[][] = [];

        const editQueued = async (...args: unknown[]): Promise<ChatQueuedMessage | null> => {
            edits.push(args);

            if (answer instanceof Error) {
                throw answer;
            }

            return answer;
        };

        return { edits, options: editableQueue(editQueued) };
    };

    /* Sends whose answer the test gives, each in the order it was sent. */
    const heldSends = () => {
        const answers: Array<(taken: boolean) => void> = [];

        return { answers, onSend: () => new Promise<boolean>((resolve) => void answers.push(resolve)) };
    };

    /* The placeholders in the text that no pill stands on, which name nothing and must never be sent. */
    const strays = (composer: Mounted): number => composer.text().split('[image]').length - 1 - pillsOf(composer.view().state).length;

    describe('a send that waits for a file still being read', () => {
        test('is called off when the read fails, so what was selected is not sent instead', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('keep THIS here');
            await edit(composer, { selection: { anchor: 5, head: 9 } });
            await paste(composer, picture('broken.png'));
            await composer.press('Enter');

            await act(async () => readers[0]!.fail());
            await settle();

            expect(composer.sent).toEqual([]);
            expect(composer.text()).toBe('keep THIS here');
        });

        test('is called off when the paste is taken back, so what is typed after goes nowhere by itself', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('first ');
            await paste(composer, picture('late.png'));
            await composer.press('Enter');
            await composer.press('z', { metaKey: true });
            await composer.type('typed after');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent).toEqual([]);
            expect(composer.text()).toBe('first typed after');
        });

        test('is called off by an edit, also when the file then comes in', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('look at ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');
            await composer.type('wait, also this');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent).toEqual([]);
            // The picture lands where it was pasted, before what was typed since.
            expect(read(composer)).toBe('look at {slow.png 1} wait, also this');
        });

        test('is called off by another paste, which makes it another message than the one asked to be sent', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('look at ');
            await paste(composer, picture('first.png'));
            await composer.press('Enter');
            await paste(composer, picture('second.png'));

            await act(async () => {
                readers[0]!.finish();
                readers[1]!.finish();
            });

            await settle();

            expect(composer.sent).toEqual([]);
            expect(read(composer)).toBe('look at {first.png 1} {second.png 2} ');
        });

        test('does not send the draft that was started after the first was put on the shelf', async () => {
            emptyShelf();
            const readers = holdReads();
            const composer = await mount();
            await composer.type('first draft ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');
            await composer.press('s', { metaKey: true, code: 'KeyS' });
            await composer.type('a new draft');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent).toEqual([]);
            expect(composer.text()).toBe('a new draft');
            expect(files(composer)).toEqual([]);
        });

        test('does not send a refused message again with the one that waited', async () => {
            const readers = holdReads();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('FIRST');
            await composer.press('Enter');
            await composer.type('SECOND ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');

            await act(async () => sends.answers[0]!(false));
            await settle();
            await act(async () => readers[0]!.finish());
            await settle();

            // The second goes as it was asked to, alone. The refused one waits beside the box until the person puts it back.
            expect(composer.sent.map((entry) => entry.text)).toEqual(['FIRST', 'SECOND [Image #1]']);
            expect(notices(composer)).toEqual(['Not sent. Your message waits here until you put it back.']);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('FIRST');
            expect(composer.sent).toHaveLength(2);
        });
    });

    describe('a file that is still being read for a draft the box no longer holds', () => {
        test('does not hold up or call off the send of the next draft', async () => {
            emptyShelf();
            const readers = holdReads();
            const composer = await mount();
            await composer.type('FIRST ');
            await paste(composer, picture('old.png'));
            await composer.press('s', { metaKey: true, code: 'KeyS' });
            await composer.type('NEW');
            await composer.press('Enter');

            // Sent at once: the read that is still under way was for the draft on the shelf.
            expect(composer.sent.map((entry) => entry.text)).toEqual(['NEW']);

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent.map((entry) => entry.text)).toEqual(['NEW']);
            expect(composer.text()).toBe('');
            expect(files(composer)).toEqual([]);
        });

        test('does not call off the send of the next draft that waits for a picture of its own', async () => {
            emptyShelf();
            const readers = holdReads();
            const composer = await mount();
            await composer.type('FIRST ');
            await paste(composer, picture('old.png'));
            await composer.press('s', { metaKey: true, code: 'KeyS' });
            await composer.type('NEW ');
            await paste(composer, picture('new.png'));
            await composer.press('Enter');
            expect(composer.sent).toEqual([]);

            // The new draft's own picture comes in while the old read still hangs: nothing of the old draft stands in its way.
            await act(async () => readers[1]!.finish());
            await settle();

            expect(composer.sent.map((entry) => [entry.text, entry.extras.attachments?.map((file) => file.name)])).toEqual([['NEW [Image #1]', ['new.png']]]);

            await act(async () => readers[0]!.finish());
            await settle();
            expect(composer.sent).toHaveLength(1);
        });

        test('takes no room from a queued message opened meanwhile, and does not hold up its first file', async () => {
            const readers = holdReads();
            const { options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount(options);
            await paste(composer, ...Array.from({ length: 8 }, (_, i) => picture(`old-${i}.png`)));
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await paste(composer, picture('new.png'));
            expect(readers).toHaveLength(9);

            await act(async () => readers[8]!.finish());
            await settle();

            expect(read(composer)).toBe('OTHER {new.png 1} ');
            expect(notice(composer)).toBe('8 files were not added, because the box has another message now');
        });

        test('a paste that was taken back does not hold up the next one', async () => {
            const readers = holdReads();
            const composer = await mount();
            await paste(composer, picture('taken-back.png'));
            await composer.press('z', { metaKey: true });
            await paste(composer, picture('next.png'));

            await act(async () => readers[1]!.finish());
            await settle();

            expect(read(composer)).toBe('{next.png 1} ');
        });
    });

    /* A queued message on a machine that changes it where it stands, whose answer to a save the test gives. */
    const savingInPlace = () => {
        const answers: Array<{ saved(message: ChatQueuedMessage | null): void; failed(): void }> = [];

        const editQueued = (): Promise<ChatQueuedMessage | null> =>
            new Promise((resolve, reject) => void answers.push({ saved: resolve, failed: () => reject(new ChatTransportError('not-connected', 'offline')) }));

        return { answers, options: editableQueue(editQueued) };
    };

    const stashed = (text: string): StashedPrompt => ({
        id: 'stash-1',
        text,
        mentions: [],
        skills: [],
        chats: [],
        attachments: [],
        createdAt: 1,
        references: []
    });

    describe('a send that waits, and text that reaches the box from outside meanwhile', () => {
        test('is called off by text that was offered to the chat', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('FIRST ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');
            await act(async () => offerDraft(CHAT, 'NEW SECRET'));

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent).toEqual([]);
            expect(composer.text()).toContain('NEW SECRET');
        });

        test('is called off by a stashed prompt that was put back', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('FIRST ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');

            await act(async () => {
                (composer.propsOf('ComposerControls')!.onRestore as (prompt: StashedPrompt) => void)(stashed('[image] typed'));
            });

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent).toEqual([]);
        });

        test('goes alone when the draft from before a queued edit comes back meanwhile, which waits beside the box', async () => {
            const readers = holdReads();
            const { answers, options } = savingInPlace();
            const composer = await mount(options);
            await composer.type('UNSENT SECRET');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.press('Enter');
            await settle();
            expect(composer.text()).toBe('');

            await composer.type('PUBLIC ');
            await paste(composer, picture('slow.png'));
            await composer.press('Enter');

            await act(async () => answers[0]!.saved({ id: 'queued', text: 'OTHER', createdAt: 1 }));
            await settle();
            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.sent.map((entry) => entry.text)).toEqual(['PUBLIC [Image #1]']);
            expect(notices(composer)).toEqual(['This message waits here until you put it back.']);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('UNSENT SECRET');
            expect(composer.sent).toHaveLength(1);
        });
    });

    describe('a refused send that comes back while a queued message is open', () => {
        test('stays out of that message: it is saved as it was written, and the refused one is put back after', async () => {
            const sends = heldSends();
            const { edits, options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount({ ...options, onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            await act(async () => sends.answers[0]!(false));
            await settle();

            expect(composer.text()).toBe('OTHER');
            expect(notices(composer)).toEqual(['A message waits here until you are done with the queued one.']);
            expect(button(composer, 'Put back')).toBeUndefined();

            await composer.press('Enter');
            await settle();

            expect((edits[0] as [string, string, { text: string }])[2].text).toBe('OTHER');
            expect(composer.text()).toBe('');

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('SECRET');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SECRET']);
        });

        test('is still there after Escape puts back what the box held before', async () => {
            const sends = heldSends();
            const { options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount({ ...options, onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await act(async () => sends.answers[0]!(false));
            await settle();

            await composer.press('Escape');
            expect(composer.text()).toBe('');

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('SECRET');
        });

        test('stays out of it too when the composer was mounted again before the message was opened', async () => {
            const sends = heldSends();
            const { options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount({ ...options, onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.remount();
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            await act(async () => sends.answers[0]!(false));
            await settle();

            expect(composer.text()).toBe('OTHER');
            expect(notices(composer)).toEqual(['A message waits here until you are done with the queued one.']);
        });
    });

    describe('a refused send that comes back while a picture is pasted over the whole text', () => {
        test('is not taken by the place held for that picture', async () => {
            const readers = holdReads();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.type('OLD');
            await edit(composer, { selection: { anchor: 0, head: 3 } });
            await paste(composer, picture('slow.png'));

            await act(async () => sends.answers[0]!(false));
            await settle();
            expect(composer.text()).toBe('OLD');

            await act(async () => readers[0]!.finish());
            await settle();

            // The picture replaced what was selected for it, and nothing else. The refused message never said it was back.
            expect(read(composer)).toBe('{slow.png 1} ');
            expect(notices(composer)).toEqual(['Not sent. Your message waits here until you put it back.']);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(read(composer)).toBe('SECRET\n\n{slow.png 1} ');
        });
    });

    describe('what a queued message leaves behind when the composer is mounted again', () => {
        test('a change that could not be saved comes back in the new composer, with what the box held before', async () => {
            const { answers, options } = savingInPlace();
            const composer = await mount(options);
            await composer.type('typed before');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed');
            await composer.press('Enter');
            await settle();
            await composer.remount();
            expect(composer.text()).toBe('');

            await act(async () => answers[0]!.failed());
            await settle();

            expect(composer.text()).toBe('OTHER changed\n\ntyped before');
        });

        test('a message taken out of the queue comes back in the new composer', async () => {
            let release: () => void = () => undefined;
            const unqueue = (): Promise<void> => new Promise((resolve) => (release = resolve));

            const info = infoOf({
                activeTurnId: 'turn-1',
                status: 'running',
                running: true,
                queue: [{ id: 'queued', text: 'Later', createdAt: 1 }]
            });

            const composer = await mount({ info, actions: { unqueue } });
            await composer.type('Typed');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.remount();
            expect(composer.text()).toBe('Typed');

            await act(async () => release());
            await settle();

            expect(composer.text()).toBe('Later\n\nTyped');
        });
    });

    describe('a refused send that comes back beside files that are still being read', () => {
        test('takes none of the room they are read into: it waits whole, and the draft stays within the limit', async () => {
            const readers = holdReads();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('one ');
            await paste(composer, picture('first.png'));
            await act(async () => readers[0]!.finish());
            await settle();
            await composer.press('Enter');
            expect(composer.sent).toHaveLength(1);

            const eight = Array.from({ length: 8 }, (_, i) => picture(`next-${i}.png`));
            await paste(composer, ...eight);
            await act(async () => sends.answers[0]!(false));
            await settle();

            await act(async () => {
                for (const reader of readers.slice(1)) {
                    reader.finish();
                }
            });

            await settle();

            expect(files(composer)).toEqual(eight.map((file) => file.name));
            expect(strays(composer)).toBe(0);

            await composer.click(button(composer, 'Put back')!);
            expect(files(composer)).toHaveLength(8);
            expect(notices(composer)).toContain('Take 1 file out first to put the message back');

            // What is in the box can be sent: nothing pushed it past the limit.
            await composer.press('Enter');
            expect(composer.sent).toHaveLength(2);
            expect(composer.sent[1]!.extras.attachments).toHaveLength(8);
        });
    });

    describe('two sends the host refuses at once', () => {
        test('never lose a file: the second waits whole beside the box when the first filled it', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            const eight = Array.from({ length: 8 }, (_, i) => picture(`eight-${i}.png`));
            await paste(composer, ...eight);
            await settle();
            await composer.press('Enter');
            await composer.type('ninth ');
            await paste(composer, picture('ninth.png'));
            await settle();
            await composer.press('Enter');
            expect(composer.text()).toBe('');

            // Both answers land before the composer draws again, so neither can read the other from a render.
            await act(async () => {
                sends.answers[0]!(false);
                sends.answers[1]!(false);
            });

            await settle();

            expect(files(composer)).toEqual(eight.map((file) => file.name));
            expect(strays(composer)).toBe(0);
            expect(notices(composer)).toEqual(['Not sent. Its files do not fit beside the ones added since.', 'Not sent. Your message is back in the box.']);

            // The ninth is still whole: once the box has room it comes back with its pill and its picture.
            await composer.press('Enter');
            await act(async () => sends.answers[2]!(true));
            await settle();
            await composer.click(button(composer, 'Put back')!);
            await settle();

            expect(read(composer)).toBe('ninth {ninth.png 1} ');
        });
    });

    describe('a file that is read late', () => {
        test('does not land in a queued message that was opened meanwhile', async () => {
            const readers = holdReads();
            const { options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount(options);
            await paste(composer, picture('late.png'));
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            expect(composer.text()).toBe('OTHER');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.text()).toBe('OTHER');
            expect(files(composer)).toEqual([]);
            expect(notice(composer)).toBe('A file was not added, because the box has another message now');
        });

        test('does not land in another chat the same composer was drawn for, and neither does the draft', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('for the first chat ');
            await paste(composer, picture('late.png'));
            await composer.switchChat('other');

            expect(composer.text()).toBe('');
            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.text()).toBe('');
            expect(files(composer)).toEqual([]);
            expect(readDraft('other')).toEqual(EMPTY_DRAFT);
            expect(readDraft(CHAT).text).toBe('for the first chat ');

            await composer.type('for the second');
            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['for the second']);
            expect(composer.sentTo).toEqual(['other']);
        });

        test('waits for the editor of a view that was hidden meanwhile, and lands when it is shown again', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('see ');
            await paste(composer, picture('hidden.png'));
            await composer.visibility(false);

            await act(async () => readers[0]!.finish());
            await settle();
            await composer.visibility(true);
            await settle();

            expect(read(composer)).toBe('see {hidden.png 1} ');
            expect(strip(composer)).toEqual([['1']]);
        });

        test('pasted over a selection keeps what was typed over that selection meanwhile', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('X OLD Y');
            await edit(composer, { selection: { anchor: 2, head: 5 } });
            await paste(composer, picture('slow.png'));
            await composer.type('NEW');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(read(composer)).toBe('X {slow.png 1} NEW Y');
        });

        test('pasted over a selection keeps what was typed right before that selection meanwhile', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('X OLD Y');
            await edit(composer, { selection: { anchor: 2, head: 5 } });
            await paste(composer, picture('slow.png'));
            await composer.caret(2);
            await composer.type('NEW');
            expect(composer.text()).toBe('X NEWOLD Y');

            await act(async () => readers[0]!.finish());
            await settle();

            expect(read(composer)).toBe('X NEW {slow.png 1} Y');
        });

        test('pasted right after another one keeps the order of the two pastes', async () => {
            const readers = holdReads();
            const composer = await mount();
            await paste(composer, picture('first.png'));
            await paste(composer, picture('second.png'));

            await act(async () => {
                readers[0]!.finish();
                readers[1]!.finish();
            });

            await settle();

            expect(read(composer)).toBe('{first.png 1} {second.png 2} ');
            expect(strip(composer)).toEqual([['1'], ['2']]);
        });

        test('a paste taken back stops counting toward the limit at once', async () => {
            const readers = holdReads();
            const composer = await mount();
            await paste(composer, ...Array.from({ length: 7 }, (_, i) => picture(`held-${i}.png`)));
            await paste(composer, picture('taken-back.png'));
            await composer.press('z', { metaKey: true });
            await paste(composer, picture('eighth.png'));

            expect(notice(composer)).toBeNull();
            expect(readers.length).toBe(9);
        });

        test('whose place in the text is gone says so, a picture and a file beside it alike', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('one two three');
            await composer.caret(5);
            await paste(composer, picture('placed.png'), picture('notes.txt', 'text/plain'));
            await edit(composer, { changes: { from: 2, to: 9 }, userEvent: 'delete' });

            await act(async () => {
                readers[0]!.finish();
                readers[1]!.finish();
            });

            await settle();

            expect(composer.text()).toBe('onhree');
            expect(files(composer)).toEqual([]);
            expect(notice(composer)).toBe('2 files were not added: their place in the text is gone');
        });

        test('a file alone whose place in the text is gone is called a file', async () => {
            const readers = holdReads();
            const composer = await mount();
            await composer.type('one two three');
            await composer.caret(5);
            await paste(composer, picture('notes.txt', 'text/plain'));
            await edit(composer, { changes: { from: 2, to: 9 }, userEvent: 'delete' });
            await act(async () => readers[0]!.finish());
            await settle();

            expect(composer.text()).toBe('onhree');
            expect(files(composer)).toEqual([]);
            expect(notice(composer)).toBe('The file was not added: its place in the text is gone');
        });
    });

    describe('a refused send and a composer that is not there', () => {
        test('comes back in the composer that was mounted again meanwhile', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('still mine ');
            await paste(composer, picture('a.png'));
            await settle();
            await composer.press('Enter');
            await composer.remount();
            expect(composer.text()).toBe('');

            await act(async () => sends.answers[0]!(false));
            await settle();

            expect(read(composer)).toBe('still mine {a.png 1} ');
            expect(readDraft(CHAT).text).toBe('still mine [image] ');
            expect(notice(composer)).toBe('Not sent. Your message is back in the box.');
        });

        test('waits for the composer of a hidden view and comes back when it is shown', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('while hidden');
            await composer.press('Enter');
            await composer.visibility(false);

            await act(async () => sends.answers[0]!(false));
            await settle();
            await composer.visibility(true);
            await settle();

            expect(composer.text()).toBe('while hidden');
        });

        test('a message that waits beside the box is still offered after the composer was mounted again', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await paste(composer, ...Array.from({ length: 8 }, (_, i) => picture(`sent-${i}.png`)));
            await settle();
            await composer.press('Enter');
            await paste(composer, picture('added.png'));
            await settle();
            await act(async () => sends.answers[0]!(false));
            await settle();
            expect(button(composer, 'Put back')).toBeDefined();

            await composer.remount();
            await settle();

            // It waited for a person, and still does: the new composer offers it and takes nothing by itself.
            expect(read(composer)).toBe('{added.png 1} ');
            expect(notices(composer)).toEqual(['Not sent. Its files do not fit beside the ones added since.']);

            // Without that picture it fits.
            await composer.click(composer.byLabel('Remove image 1, added.png')!);
            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(pillsOf(composer.view().state)).toHaveLength(8);
            expect(strays(composer)).toBe(0);
        });
    });

    describe('a queued message whose change could not be saved', () => {
        test('waits whole beside the box when its files do not fit, with no placeholder left that names nothing', async () => {
            const { edits, options } = editingInPlace(null);
            const composer = await mount(options);
            const eight = Array.from({ length: 8 }, (_, i) => picture(`before-${i}.png`));
            await paste(composer, ...eight);
            await settle();
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await paste(composer, picture('new.png'));
            await settle();
            expect(read(composer)).toBe('OTHER {new.png 1} ');

            await composer.press('Enter');
            await settle();

            // What the box held before is back, and the change that could not be saved waits with its picture.
            expect(edits).toHaveLength(1);
            expect(files(composer)).toEqual(eight.map((file) => file.name));
            expect(strays(composer)).toBe(0);
            expect(notices(composer)).toEqual(['This message waits here, because its files do not fit with the ones in the box.']);

            await composer.press('Enter');
            expect(composer.sent).toHaveLength(1);
            expect(composer.sent[0]!.text).not.toContain('[image]');
            expect(composer.sent[0]!.extras.attachments?.map((file) => file.name)).toEqual(eight.map((file) => file.name));

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(read(composer)).toBe('OTHER {new.png 1}');
            expect(files(composer)).toEqual(['new.png']);
        });
    });

    /* Fires a key at the editor without letting the composer draw first. */
    const key = (composer: Mounted, name: string): void => {
        const event = new composer.page.window.Event('keydown', { bubbles: true, cancelable: true });
        Object.assign(event, { key: name, keyCode: KEY_CODES[name], altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, isComposing: false });
        composer.view().contentDOM.dispatchEvent(event);
    };

    describe('a queued message that is open in the box when the composer leaves', () => {
        const open = async () => {
            const sends = heldSends();
            const { edits, options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            const composer = await mount({ ...options, onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.type('ORIGINAL DRAFT');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await act(async () => sends.answers[0]!(false));
            await settle();

            return { composer, edits };
        };

        test('is no draft of the chat: storage keeps the one that waits under it', async () => {
            const { composer } = await open();

            expect(composer.text()).toBe('OTHER');
            expect(readDraft(CHAT).text).toBe('ORIGINAL DRAFT');

            await composer.caret(composer.text().length);
            await composer.type(' changed');
            expect(readDraft(CHAT).text).toBe('ORIGINAL DRAFT');
        });

        test('is still open after another chat was on screen, apart from the draft under it and from a refused send', async () => {
            const { composer, edits } = await open();
            await composer.caret(composer.text().length);
            await composer.type(' changed');

            await composer.switchChat('other');
            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([]);
            expect(readDraft('other')).toEqual(EMPTY_DRAFT);

            await composer.switchChat(CHAT);
            await settle();
            expect(composer.text()).toBe('OTHER changed');
            expect(notices(composer)).toEqual(['A message waits here until you are done with the queued one.']);
            expect(button(composer, 'Put back')).toBeUndefined();

            // Enter saves the queued message where it stands. Nothing of it, of the draft or of the refused send goes out as a message.
            await composer.press('Enter');
            await settle();
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SECRET']);
            expect((edits[0] as [string, string, { text: string }])[2].text).toBe('OTHER changed');
            expect(composer.text()).toBe('ORIGINAL DRAFT');

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('SECRET\n\nORIGINAL DRAFT');
        });

        test('gives the draft under it back on Escape, also in the composer that was mounted again', async () => {
            const { composer, edits } = await open();
            await composer.remount();
            await settle();
            expect(composer.text()).toBe('OTHER');

            await composer.press('Escape');
            expect(composer.text()).toBe('ORIGINAL DRAFT');
            expect(edits).toEqual([]);

            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SECRET', 'ORIGINAL DRAFT']);
        });

        test('leaves text that is offered to the chat meanwhile to the draft under it', async () => {
            const { composer } = await open();
            await composer.switchChat('other');
            await act(async () => offerDraft(CHAT, 'OFFERED'));
            expect(readDraft(CHAT).text).toBe('ORIGINAL DRAFT\n\nOFFERED');

            await composer.switchChat(CHAT);
            await settle();
            expect(composer.text()).toBe('OTHER');

            await composer.press('Escape');
            expect(composer.text()).toBe('ORIGINAL DRAFT\n\nOFFERED');
        });

        test('saved as the composer leaves brings the draft under it back once', async () => {
            const { answers, options } = savingInPlace();
            const composer = await mount(options);
            await composer.type('typed before');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            // Enter and the unmount in one step: the composer never drew the box it emptied.
            await composer.remount(() => key(composer, 'Enter'));

            await settle();
            expect(composer.text()).toBe('');

            await act(async () => answers[0]!.saved({ id: 'queued', text: 'OTHER', createdAt: 1 }));
            await settle();
            expect(composer.text()).toBe('typed before');
        });
    });

    describe('a refused send whose answer comes as the composer leaves', () => {
        test('waits beside the box of the next composer when the box was reading a file', async () => {
            const readers = holdReads();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('RETURN ');
            await paste(composer, picture('sent.png'));
            await act(async () => readers[0]!.finish());
            await settle();
            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['RETURN [Image #1]']);

            await composer.type('CURRENT');
            await paste(composer, picture('slow.png'));

            // The answer reaches the composer, which is gone before it drew what it did with it.
            await composer.remount(async () => {
                sends.answers[0]!(false);
                await answered();
            });

            await settle();

            expect(composer.text()).toBe('CURRENT');
            expect(notices(composer)).toEqual(['Not sent. Your message waits here until you put it back.']);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(read(composer)).toBe('RETURN {sent.png 1}\n\nCURRENT');
            expect(files(composer)).toEqual(['sent.png']);
        });

        test('is in the box of the next composer when the box was quiet', async () => {
            withStorage();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('RETURN ');
            await paste(composer, picture('sent.png'));
            await settle();
            await composer.press('Enter');

            await composer.remount(async () => {
                sends.answers[0]!(false);
                await answered();
            });

            await settle();

            // Once: it was in the draft and in storage before the composer left, and nothing waits to come back a second time.
            expect(read(composer)).toBe('RETURN {sent.png 1} ');
            expect(files(composer)).toEqual(['sent.png']);
            expect(notices(composer).filter((line) => line.includes('waits'))).toEqual([]);
        });

        test('the same message refused twice comes back twice', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('AGAIN');
            await composer.press('Enter');
            await act(async () => sends.answers[0]!(false));
            await settle();
            expect(composer.text()).toBe('AGAIN');

            await composer.press('Enter');
            expect(composer.text()).toBe('');
            await act(async () => sends.answers[1]!(false));
            await settle();
            expect(composer.text()).toBe('AGAIN');
        });
    });

    describe('a refused send that comes back in the same step as the next thing a person does', () => {
        test('is in the box before a letter typed right after it, which then stands in the same draft', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('RETURN ');
            await paste(composer, picture('sent.png'));
            await settle();
            await composer.press('Enter');
            await composer.type('NEXT');

            await act(async () => {
                sends.answers[0]!(false);
                await answered();
                const target = composer.view();
                target.dispatch(target.state.replaceSelection('!'), { userEvent: 'input.type' });
            });

            await settle();

            expect(read(composer)).toContain('RETURN {sent.png 1}');
            expect(read(composer)).toContain('NEXT');
            expect(read(composer)).toContain('!');
            expect(files(composer)).toEqual(['sent.png']);
            expect(strays(composer)).toBe(0);
        });

        test('is not lost to an Enter pressed right after it', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('RETURN ');
            await paste(composer, picture('sent.png'));
            await settle();
            await composer.press('Enter');
            await composer.type('NEXT');

            await act(async () => {
                sends.answers[0]!(false);
                await answered();
                key(composer, 'Enter');
            });

            await settle();

            // It was in the box when Enter was pressed, so it went with what was typed since: once, with its picture.
            expect(composer.sent.map((entry) => entry.text)).toEqual(['RETURN [Image #1]', 'RETURN [Image #1]\n\nNEXT']);
            expect(composer.sent[1]!.extras.attachments?.map((file) => file.name)).toEqual(['sent.png']);
            expect(composer.text()).toBe('');
            expect(notices(composer).filter((line) => line.includes('waits'))).toEqual([]);
        });
    });

    describe('a refused send that waits to be put back when the composer leaves', () => {
        const waiting = async (): Promise<Mounted> => {
            withStorage();
            const readers = holdReads();
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.type('PUBLIC ');
            await paste(composer, picture('slow.png'));
            await act(async () => sends.answers[0]!(false));
            await settle();
            await act(async () => readers[0]!.finish());
            await settle();
            expect(button(composer, 'Put back')).toBeDefined();

            return composer;
        };

        /* It is in no draft until a person puts it there, and then once. */
        const stillWaits = async (composer: Mounted): Promise<void> => {
            await settle();
            expect(read(composer)).toBe('PUBLIC {slow.png 1} ');
            expect(notices(composer)).toEqual(['Not sent. Your message waits here until you put it back.']);

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(read(composer)).toBe('SECRET\n\nPUBLIC {slow.png 1} ');
            expect(files(composer)).toEqual(['slow.png']);
            expect(button(composer, 'Put back')).toBeUndefined();
        };

        test('still waits after another chat was on screen, which it stays out of', async () => {
            const composer = await waiting();
            await composer.switchChat('other');
            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([]);
            expect(readDraft('other')).toEqual(EMPTY_DRAFT);

            await composer.switchChat(CHAT);
            await stillWaits(composer);
        });

        test('still waits in the composer that was mounted again', async () => {
            const composer = await waiting();
            await composer.remount();
            await stillWaits(composer);
        });

        test('still waits when the view was hidden and is shown again', async () => {
            const composer = await waiting();
            await composer.visibility(false);
            await composer.visibility(true);
            await stillWaits(composer);
        });
    });

    describe('a machine that does not change queued messages for a while, with one open in the box', () => {
        const CANNOT_SAVE = 'A queued message cannot be saved right now. Your change stays here.';

        test('keeps the edit: Enter says it cannot be saved, and Escape ends it for a message that waited', async () => {
            const sends = heldSends();
            const { edits, options } = editingInPlace({ id: 'queued', text: 'OTHER', createdAt: 1 });
            let can = true;
            const composer = await mount({ ...options, host: { ...options.host, useCanEditQueued: () => can }, onSend: sends.onSend });
            await composer.type('SECRET');
            await composer.press('Enter');
            await composer.type('BEFORE');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await act(async () => sends.answers[0]!(false));
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed');

            can = false;
            await composer.visibility(true);
            await settle();

            // Nothing a person wrote goes away by itself, and the message that waited says what it waits for.
            expect(composer.text()).toBe('OTHER changed');
            expect(notices(composer)).toEqual(['A message waits here until you are done with the queued one.']);

            await composer.press('Enter');
            await settle();
            expect(composer.text()).toBe('OTHER changed');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SECRET']);
            expect(edits).toEqual([]);
            expect(notices(composer)).toContain(CANNOT_SAVE);

            await composer.press('Escape');
            expect(composer.text()).toBe('BEFORE');

            await composer.click(button(composer, 'Put back')!);
            await settle();
            expect(composer.text()).toBe('SECRET\n\nBEFORE');

            // The box is a draft again: Enter sends it, and nothing is written to the queue.
            await composer.press('Enter');
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SECRET', 'SECRET\n\nBEFORE']);
            expect(edits).toEqual([]);
        });

        test('keeps the change and its picture in a composer that came back before the machine said what it can do', async () => {
            const { edits, options } = editingInPlace({ id: 'queued', text: 'saved', createdAt: 1 });
            let can = true;
            const composer = await mount({ ...options, host: { ...options.host, useCanEditQueued: () => can } });
            await composer.type('BEFORE');
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed ');
            await paste(composer, picture('edited.png'));
            await settle();
            expect(read(composer)).toBe('OTHER changed {edited.png 1} ');

            can = false;
            await composer.remount();
            await settle();
            expect(read(composer)).toBe('OTHER changed {edited.png 1} ');
            expect(files(composer)).toEqual(['edited.png']);

            can = true;
            await composer.visibility(true);
            await settle();
            expect(read(composer)).toBe('OTHER changed {edited.png 1} ');
            expect(notices(composer)).toEqual([]);

            await composer.press('Enter');
            await settle();
            const [, , edit] = edits[0] as [string, string, { text: string; attachments: Array<{ name: string }> }];
            expect(edit.text).toBe('OTHER changed [Image #1]');
            expect(edit.attachments.map((file) => file.name)).toEqual(['edited.png']);
            expect(composer.sent).toEqual([]);
            expect(composer.text()).toBe('BEFORE');
        });

        test('opens no other queued message meanwhile, and says why', async () => {
            const { edits, options } = editingInPlace({ id: 'queued', text: 'saved', createdAt: 1 });
            let can = true;
            const composer = await mount({ ...options, host: { ...options.host, useCanEditQueued: () => can } });
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' changed');

            can = false;
            await composer.visibility(true);
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();

            expect(composer.text()).toBe('OTHER changed');
            expect(notices(composer)).toEqual([CANNOT_SAVE]);
            expect(composer.calls.filter(([name]) => name === 'unqueue')).toEqual([]);
            expect(edits).toEqual([]);
        });
    });

    describe('a queued message whose files are still being read when the composer leaves', () => {
        const reading = async () => {
            const reads: Array<() => void> = [];

            const attachments = {
                useUrl: () => ({ url: null, failure: null }),
                read: () => new Promise<Blob>((resolve) => void reads.push(() => resolve(new Blob(['image'], { type: 'image/png' }))))
            } as unknown as ChatHost['attachments'];

            const info = infoOf({
                activeTurnId: 'turn-1',
                status: 'running',
                running: true,
                queue: [
                    {
                        id: 'old',
                        text: 'OLD [Image #1]',
                        attachments: [{ id: 'att-1', name: 'old.png', mime: 'image/png', size: 5, path: '/tmp/old.png' }],
                        createdAt: 1
                    },
                    { id: 'new', text: 'NEW', createdAt: 2 }
                ]
            });

            const composer = await mount({
                info,
                actions: { editQueued: async () => null },
                host: { attachments, useCanEditQueued: () => true, notify: () => undefined }
            });

            const editOf = (index: number): Element => [...composer.page.host.querySelectorAll('[aria-label^="Edit task"]')][index]!;
            await composer.type('MINE');
            await composer.click(editOf(0));
            await composer.remount();
            await settle();
            expect(composer.text()).toBe('MINE');

            return { composer, reads, editOf };
        };

        test('does not open over the queued message the next composer has open', async () => {
            const { composer, reads, editOf } = await reading();
            await composer.click(editOf(1));
            await settle();
            await composer.caret(composer.text().length);
            await composer.type(' unsaved');

            await act(async () => reads[0]!());
            await settle();
            expect(composer.text()).toBe('NEW unsaved');

            await composer.remount();
            await settle();
            expect(composer.text()).toBe('NEW unsaved');
            expect(files(composer)).toEqual([]);

            await composer.press('Escape');
            expect(composer.text()).toBe('MINE');
        });

        test('opens nothing in a chat whose next composer holds its own draft', async () => {
            const { composer, reads } = await reading();

            await act(async () => reads[0]!());
            await settle();
            expect(composer.text()).toBe('MINE');

            await composer.remount();
            await settle();
            expect(composer.text()).toBe('MINE');
            expect(files(composer)).toEqual([]);
        });
    });

    describe('a send as the composer leaves', () => {
        test('comes back once when the host did not take it', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('SENT');

            // Enter and the unmount in one step: the composer never drew the box it emptied.
            await composer.remount(() => key(composer, 'Enter'));
            await settle();
            expect(composer.sent.map((entry) => entry.text)).toEqual(['SENT']);
            expect(composer.text()).toBe('');

            await act(async () => sends.answers[0]!(false));
            await settle();
            expect(composer.text()).toBe('SENT');
        });

        test('leaves no draft behind when the host took it', async () => {
            const sends = heldSends();
            const composer = await mount({ onSend: sends.onSend });
            await composer.type('SENT');
            await composer.remount(() => key(composer, 'Enter'));
            await act(async () => sends.answers[0]!(true));
            await settle();

            expect(composer.text()).toBe('');
            expect(readDraft(CHAT)).toEqual(EMPTY_DRAFT);
        });
    });

    describe('a queued message saved from an empty box', () => {
        test('leaves nothing to put back, also when another one was opened before the machine answered', async () => {
            const { answers, options } = savingInPlace();
            const composer = await mount(options);
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            await composer.press('Enter');
            await settle();
            await composer.click(composer.byLabel('Edit task 1')!);
            await settle();
            expect(composer.text()).toBe('OTHER');

            await act(async () => answers[0]!.saved({ id: 'queued', text: 'OTHER', createdAt: 1 }));
            await settle();
            expect(notices(composer)).toEqual([]);

            await composer.press('Escape');
            expect(composer.text()).toBe('');
            expect(notices(composer)).toEqual([]);
            expect(button(composer, 'Put back')).toBeUndefined();
        });
    });

    describe('a stashed prompt put back under a draft that begins with a pill', () => {
        test('names nothing, also when it reads like the placeholder', async () => {
            const composer = await mount();
            await paste(composer, picture('a.png'));
            await settle();
            expect(composer.text()).toBe('[image] ');

            await act(async () => {
                (composer.propsOf('ComposerControls')!.onRestore as (prompt: StashedPrompt) => void)(stashed('[image] typed'));
            });

            expect(read(composer)).toBe('{a.png 1}\n\n[image] typed');
            expect(files(composer)).toEqual(['a.png']);
        });
    });

    describe('the file picker', () => {
        test('puts the picture at the caret the editor held when it lost the focus to the picker', async () => {
            const composer = await mount();
            await composer.type('see  here');
            await composer.caret(4);
            await composer.fire(composer.view().contentDOM, 'blur', { relatedTarget: null });

            await act(async () => {
                (composer.propsOf('ComposerControls')!.onFiles as (picked: File[]) => void)([picture('picked.png')]);
            });

            await settle();
            expect(read(composer)).toBe('see {picked.png 1} here');
        });
    });
});
