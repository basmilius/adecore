import { afterEach, expect, test } from 'bun:test';
import type { ChatSubagentItem } from '@adecore/agent-contracts';
import type { ChatThreadInfo } from '../chat-sink';
import type { PromptSubject } from '../host/prompts';
import type { ChatScope } from '../scope';
import { useChats } from '../state/chats';
import { PROMPT_SAMPLES } from '../testing/prompts';
import { ChatPromptFeed } from './pending-prompts';

const APPROVAL = PROMPT_SAMPLES.find((sample) => sample.label === 'Permission · Command')!.items[0]!;

function keyOf(id: string) {
    return `prompt-feed/${id}`;
}

function info(chatId: string, waiting = true): ChatThreadInfo {
    return { chatId, provider: 'grok', status: waiting ? 'needs-you' : 'running' } as ChatThreadInfo;
}

function child(childId: string): ChatSubagentItem {
    return { kind: 'subagent', id: `spawn-${childId}`, childId, description: childId, status: 'running' } as ChatSubagentItem;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }

    useChats.getState().forgetWhere((key) => key.startsWith('prompt-feed/') || key.startsWith('other-feed/'));
});

function follow() {
    const held: string[] = [];
    const released: string[] = [];
    let subjects: PromptSubject[] = [];

    const scope = {
        keyOf,
        chats: {
            observe: (id: string) => {
                held.push(id);

                return () => {
                    released.push(id);
                };
            }
        }
    } as unknown as ChatScope;

    const feed = new ChatPromptFeed(scope, 'main', (next) => {
        subjects = next;
    });

    cleanups.push(() => feed.dispose());
    feed.start();

    return { feed, held, released, subjects: () => subjects };
}

test('follows later descendants and paged requests, keeps their recipients apart, and ignores other scopes', () => {
    useChats.getState().reset(keyOf('main'), info('main'), [APPROVAL, child('first')]);
    const following = follow();
    expect(following.held).toEqual(['first']);
    expect(following.subjects()).toEqual([{ kind: 'chat', nodeId: 'main', item: APPROVAL }]);

    useChats
        .getState()
        .reset(keyOf('first'), info('first'), [], { history: { start: 20, cursor: 'older' }, pending: [APPROVAL], subagents: [child('nested')] });

    useChats.getState().reset('other-feed/nested', info('nested'), [APPROVAL]);
    expect(following.held).toEqual(['first', 'nested']);
    expect(following.subjects()).toHaveLength(2);
    useChats.getState().reset(keyOf('nested'), info('nested'), [APPROVAL]);

    expect(following.subjects()).toEqual([
        { kind: 'chat', nodeId: 'main', item: APPROVAL },
        { kind: 'chat', nodeId: 'first', item: APPROVAL, source: { label: 'first', provider: 'grok' } },
        { kind: 'chat', nodeId: 'nested', item: APPROVAL, source: { label: 'nested', provider: 'grok' } }
    ]);

    useChats.getState().status(keyOf('nested'), info('nested', false));
    expect(following.subjects().map((subject) => subject.nodeId)).toEqual(['main', 'first']);
    following.feed.dispose();
    expect(following.released).toEqual(['first', 'nested']);
});

test('discovers a child created in a streamed event and releases a settled branch', () => {
    useChats.getState().reset(keyOf('main'), info('main', false), []);
    const following = follow();
    useChats.getState().apply(keyOf('main'), { type: 'item', item: child('later') });
    expect(following.held).toEqual(['later']);
    useChats.getState().reset(keyOf('later'), info('later'), [APPROVAL]);
    expect(following.subjects().map((subject) => subject.nodeId)).toEqual(['later']);
    useChats.getState().status(keyOf('later'), info('later', false));
    useChats.getState().apply(keyOf('main'), { type: 'item', item: { ...child('later'), status: 'done' } });
    expect(following.subjects()).toEqual([]);
    expect(following.released).toEqual(['later']);
});

test('finds the request of a settled child whose own status alone says it waits again', () => {
    useChats.getState().reset(keyOf('main'), info('main', false), [{ ...child('settled'), status: 'done' }]);
    const following = follow();
    expect(following.held).toEqual([]);

    useChats.getState().status(keyOf('stranger'), info('stranger'));
    expect(following.held).toEqual([]);

    useChats.getState().status(keyOf('settled'), info('settled'));
    expect(following.held).toEqual(['settled']);
    useChats.getState().reset(keyOf('settled'), info('settled'), [APPROVAL]);
    expect(following.subjects().map((subject) => subject.nodeId)).toEqual(['settled']);
});

test('never offers a request of a newer host to answer, also once a known one turns into one', () => {
    const unread = {
        kind: 'unknown',
        id: APPROVAL.id,
        createdAt: APPROVAL.createdAt,
        turnId: APPROVAL.turnId,
        raw: { ...APPROVAL, decision: 'escalated' }
    } as const;
    const unreadPending = { ...unread, id: 'later-request', raw: { ...APPROVAL, id: 'later-request', allowAlways: { label: 'Always' } } };
    useChats.getState().reset(keyOf('main'), info('main'), [APPROVAL]);
    const following = follow();
    expect(following.subjects()).toEqual([{ kind: 'chat', nodeId: 'main', item: APPROVAL }]);

    useChats.getState().apply(keyOf('main'), { type: 'item', item: unread });
    useChats.getState().apply(keyOf('main'), { type: 'item', item: unreadPending });

    expect(following.subjects()).toEqual([]);
});

test('reports nothing while a thread and its child only stream text, and still finds the request that follows', () => {
    const reply = { id: 'r', kind: 'assistant' as const, createdAt: 0, turnId: null, text: 'Hello', streaming: true };
    const childReply = { id: 'cr', kind: 'assistant' as const, createdAt: 0, turnId: null, text: 'Working', streaming: true };
    useChats.getState().reset(keyOf('main'), info('main', false), [reply, child('worker')]);
    useChats.getState().reset(keyOf('worker'), info('worker', false), [childReply]);
    useChats.getState().reset('other-feed/chat', info('chat', false), [reply]);

    let emissions = 0;
    let subjects: PromptSubject[] = [];
    const scope = { keyOf, chats: { observe: () => () => {} } } as unknown as ChatScope;

    const feed = new ChatPromptFeed(scope, 'main', (next) => {
        emissions += 1;
        subjects = next;
    });

    cleanups.push(() => feed.dispose());
    feed.start();

    const emissionsAfterStart = emissions;

    for (let i = 0; i < 20; i++) {
        useChats.getState().apply(keyOf('main'), { type: 'delta', itemId: 'r', text: ' word' });
        useChats.getState().apply(keyOf('worker'), { type: 'delta', itemId: 'cr', text: ' step' });
        useChats.getState().apply('other-feed/chat', { type: 'delta', itemId: 'r', text: ' other' });
    }

    expect(emissions).toBe(emissionsAfterStart);

    useChats.getState().apply(keyOf('worker'), { type: 'item', item: APPROVAL });
    useChats.getState().status(keyOf('worker'), info('worker', true));
    expect(subjects.map((subject) => subject.nodeId)).toEqual(['worker']);
});
