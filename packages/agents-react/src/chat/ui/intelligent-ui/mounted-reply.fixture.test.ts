/*
 * What the DOM tests of a UI block share: a finished block mounted in a page, and typing into its fields.
 * Named as a test so the package does not ship it; it holds none.
 */
import { compileUi, type UiNode } from '@adecore/intelligent-ui';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { UiReply } from './UiReply';

let scopes = 0;

/* The `path` each node of the mounted block was written with, by node id: what a backend reads from the block it stored. */
export const paths = new Map<string, string>();

function recordPaths(nodes: readonly UiNode[]): void {
    for (const node of nodes) {
        if (typeof node.props.path === 'string') {
            paths.set(node.id, node.props.path);
        }

        recordPaths(node.children);
    }
}

/* A finished block of `source` in a page under `host`; every mount is a scope of its own, so no fold or input is remembered from another test. */
export async function mountReply(source: string, host: Partial<ChatHost> = {}) {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const text = '```ui\n' + source + '\n```';
    const compiled = (reply: string, final: boolean) => compileUi(reply, { id: 'item', final }).map((block) => ({ ...block, revision: 'revision' }));
    const blocks = compiled(text, true);
    paths.clear();
    recordPaths(blocks[0]!.nodes);
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    const scopeId = `scope-${scopes++}`;

    const draw = (reply: string, drawn: typeof blocks, phase: 'streaming' | 'final') =>
        act(async () =>
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(UiReply, { text: reply, blocks: drawn, context: { scopeId, chatId: 'chat', itemId: 'item', phase } })
                )
            )
        );

    await draw(text, blocks, 'final');

    return {
        element,
        blocks,
        /* Draws the block again as a reply that has streamed in only as far as `partial`. */
        streamed: (partial: string) => draw('```ui\n' + partial, compiled('```ui\n' + partial, false), 'streaming'),
        finished: () => draw(text, blocks, 'final'),
        /* Takes the block away and draws it again, as a thread does with a row that scrolls out and back in. */
        remounted: async () => {
            await act(async () => root.render(null));
            await draw(text, blocks, 'final');
        },
        button: (label: string) => [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === label),
        /* Lets a timer of no delay run, which is how a block first checks its links. */
        settle: () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))),
        unmount: async () => {
            await act(async () => root.unmount());
            element.remove();
            Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
        }
    };
}

export function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    // React tracks the value through the prototype's setter, so a plain assignment would not look like typing.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}
