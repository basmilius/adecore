import { expect, test } from 'bun:test';
import type { ChatApprovalItem, ChatToolItem } from '@adecore/agent-contracts';
import { createPage } from '@adecore/editor/testing';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo } from '../../../chat-sink';
import { ChatHostProvider } from '../../../host/host';
import { lendPage } from '../../../page-globals.fixture.test';
import { ChatScopeContext } from '../../../scope';
import { testScope } from '../../../scope.fixture.test';
import { useChats } from '../../../state/chats';
import { emptyPromptDraft } from '../../prompts/logic/prompts';
import { ApprovalBody } from '../../prompts/ui/ApprovalBody';
import { WorkGroupRow, WorkLiveRow } from './WorkRows';

const scope = testScope('approval-wait-test');

const info = { chatId: 'chat', provider: 'antigravity', status: 'needs-you', activeTurnId: 'turn', background: [] } as unknown as ChatThreadInfo;

const tool = {
    id: 'tool-item',
    kind: 'tool',
    createdAt: 0,
    turnId: 'turn',
    toolUseId: 'call',
    name: 'Bash',
    input: { command: 'ruimte-context list' },
    output: null,
    state: 'running',
    parentToolUseId: null
} as ChatToolItem;

function approvalOf(description: string | null): ChatApprovalItem {
    return {
        id: 'approval-item',
        kind: 'approval',
        createdAt: 1,
        turnId: 'turn',
        requestId: 'request',
        toolUseId: 'call',
        toolName: 'Bash',
        input: { command: 'ruimte-context list' },
        description,
        canAllowAlways: true,
        decision: 'pending'
    } as ChatApprovalItem;
}

async function render(node: ReactNode): Promise<{ text: string; done(): Promise<void> }> {
    const page = createPage();
    const restoreGlobals = lendPage(page);
    const root = createRoot(page.host);

    await act(async () =>
        root.render(
            <ChatHostProvider host={{}}>
                <ChatScopeContext.Provider value={scope}>{node}</ChatScopeContext.Provider>
            </ChatHostProvider>
        )
    );

    return {
        text: page.host.textContent ?? '',
        async done() {
            await act(async () => root.unmount());
            useChats.getState().forgetWhere((key) => key.startsWith('approval-wait-test/'));
            restoreGlobals();
        }
    };
}

test('a call that waits on the person says so instead of counting the wait as running time', async () => {
    useChats.getState().reset(scope.keyOf('chat'), info, [tool, approvalOf(null)]);
    const waiting = await render(<WorkLiveRow chatId="chat" tool={tool} />);
    expect(waiting.text).toContain('waiting for you');
    expect(waiting.text).not.toMatch(/\d/);
    await waiting.done();

    useChats.getState().reset(scope.keyOf('chat'), info, [tool, { ...approvalOf(null), decision: 'allow' } as ChatApprovalItem]);
    const running = await render(<WorkLiveRow chatId="chat" tool={tool} />);
    expect(running.text).not.toContain('waiting for you');
    expect(running.text).toMatch(/\d/);
    await running.done();
});

test('the line of a run says which call it is at, and turns to the person while that call waits', async () => {
    const done = { ...tool, id: 'done', toolUseId: 'done', input: { command: 'ls' }, state: 'done' } as ChatToolItem;
    const row = (tools: ChatToolItem[], expanded = false) => (
        <WorkGroupRow chatId="chat" tools={tools} summary="2 commands" expanded={expanded} onToggle={() => {}} />
    );

    useChats.getState().reset(scope.keyOf('chat'), info, [done, tool]);
    const running = await render(row([done, tool]));
    expect(running.text).toMatch(/2 commands.*ruimte-context list.*\d/);
    await running.done();

    const several = await render(row([{ ...done, state: 'running' }, tool]));
    expect(several.text).toContain('2 running');
    expect(several.text).not.toContain('ruimte-context list');
    await several.done();

    const opened = await render(row([done, tool], true));
    expect(opened.text).not.toContain('ruimte-context list');
    await opened.done();

    useChats.getState().reset(scope.keyOf('chat'), info, [done, tool, approvalOf(null)]);
    const waiting = await render(row([done, tool]));
    expect(waiting.text).toContain('waiting for you');
    await waiting.done();
});

test('an approval leaves out a description that only repeats its command', async () => {
    const draft = emptyPromptDraft();
    const same = await render(<ApprovalBody item={approvalOf('ruimte-context list')} draft={draft} onDraft={() => {}} denyReason={false} locked={false} />);
    expect(same.text.split('ruimte-context list')).toHaveLength(2);
    await same.done();

    const own = await render(<ApprovalBody item={approvalOf('List the linked context')} draft={draft} onDraft={() => {}} denyReason={false} locked={false} />);
    expect(own.text).toContain('List the linked context');
    expect(own.text).toContain('ruimte-context list');
    await own.done();
});

test('an approval says why the CLI asks', async () => {
    const draft = emptyPromptDraft();
    const item = { ...approvalOf('List the linked context'), reason: 'Path is outside allowed working directories' };
    const card = await render(<ApprovalBody item={item} draft={draft} onDraft={() => {}} denyReason={false} locked={false} />);
    expect(card.text).toContain('Path is outside allowed working directories');
    await card.done();
});
