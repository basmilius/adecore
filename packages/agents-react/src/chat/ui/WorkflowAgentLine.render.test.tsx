import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ChatWorkflowAgent } from '@adecore/agent-contracts';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { lendPage } from '../../page-globals.fixture.test';
import type { WorkflowAgentView } from '../logic/workflow';
import { WorkflowAgentLine } from './WorkflowAgentLine';

let page: ReturnType<typeof createPage>;
let root: Root;
let restoreGlobals: () => void;

beforeEach(() => {
    page = createPage();
    restoreGlobals = lendPage(page);
    root = createRoot(page.host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    restoreGlobals();
});

function viewOf(agentId: string | null): WorkflowAgentView {
    const agent: ChatWorkflowAgent = {
        index: 0,
        label: 'Review',
        phaseIndex: null,
        agentId,
        status: 'running',
        startedAt: null,
        durationMs: null,
        lastTool: null
    };

    return { agent, state: agentId === null ? 'waiting' : 'running' };
}

async function draw(view: WorkflowAgentView, onOpen?: () => void): Promise<HTMLButtonElement> {
    await act(async () => root.render(<WorkflowAgentLine view={view} provider={undefined} onOpen={onOpen} />));

    return page.host.querySelector('button')!;
}

function arrow() {
    return page.host.querySelector('.lucide-chevron-right');
}

test('a line that opens draws the arrow and opens its agent on a press', async () => {
    const opened: string[] = [];
    const button = await draw(viewOf('agent-1'), () => opened.push('open'));

    expect(arrow()).not.toBeNull();
    expect(button.disabled).toBe(false);

    await act(async () => button.click());

    expect(opened).toEqual(['open']);
});

test('a line whose agent still waits draws no arrow', async () => {
    const button = await draw(viewOf(null), () => {});

    expect(arrow()).toBeNull();
    expect(button.disabled).toBe(true);
});

test('a line without an open draws no arrow', async () => {
    const button = await draw(viewOf('agent-1'));

    expect(arrow()).toBeNull();
    expect(button.disabled).toBe(true);
});
