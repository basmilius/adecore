/*
 * What the tests of the diff views share: a page with a React root under a chat host a test may swap.
 * Named as a test so the package does not ship it; it holds none.
 */

import { createPage } from '@adecore/editor/testing';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { lendPage } from '../../../page-globals.fixture.test';

export const CODE: ChatHost['code'] = { useMode: () => 'light', useThemes: () => ({ light: 'github-light', dark: 'github-dark' }), custom: [] };

interface HostedRoot {
    render(view: ReactNode): void;
}

let host: Partial<ChatHost> = {};
let hosts = 0;

/* A provider reads its host once, so a new host mounts the next render again under a key of its own. */
export function setHost(next: Partial<ChatHost>): void {
    host = next;
    hosts += 1;
}

export async function mounted(run: (page: ReturnType<typeof createPage>, root: HostedRoot) => Promise<void>): Promise<void> {
    const page = createPage();
    let frame = 0;

    const restore = lendPage(page, {
        customElements: page.window.customElements,
        // A frame never comes by itself; a test that wants one replaces these.
        requestAnimationFrame: () => ++frame,
        cancelAnimationFrame: () => {}
    });

    // The error a boundary caught is what a test of a failed diff sets off, so it stays out of the output.
    const root = createRoot(page.host, { onCaughtError: () => {} });

    try {
        await run(page, {
            render: (view) =>
                root.render(
                    <ChatHostProvider key={hosts} host={host}>
                        {view}
                    </ChatHostProvider>
                )
        });
    } finally {
        await act(async () => root.unmount());
        setHost({});
        restore();
    }
}
