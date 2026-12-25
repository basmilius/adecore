import { afterEach, beforeEach, expect, test } from 'bun:test';
import { UIProvider } from '@adecore/ui';
import { EditorView } from '@codemirror/view';
import i18next from 'i18next';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatHostProvider } from '../../host/host';
import { ChatScopeContext, type ChatScope } from '../../scope';
import type { PromptDraft } from './composer/use-prompt-menus';
import { PromptEditor } from './PromptEditor';

const SCOPE = 'prompt-editor-test';

const scope = {
    id: SCOPE,
    keyOf: (chatId: string) => `${SCOPE}/${chatId}`,
    owns: (key: string) => key.startsWith(`${SCOPE}/`),
    transport: { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} }
} as unknown as ChatScope;

const EMPTY: PromptDraft = { text: '', mentions: [], skills: [], chats: [], references: [] } as unknown as PromptDraft;

let root: Root;
let container: HTMLElement;

function Field() {
    const [draft, setDraft] = useState(EMPTY);

    return (
        <PromptEditor
            value={draft}
            onChange={setDraft}
            label="Prompt"
            placeholder="What should the agent do?"
            skills={[{ name: 'report', description: 'Writes a report.', source: 'user' }]}
            slashCommands={['report']}
            cwd={null}
            referables={{ items: [], chatsOnly: false }}
            footer={
                <>
                    <button type="button">Settings</button>
                    <span data-testid="space" className="grow" />
                </>
            }
        />
    );
}

function editor(): EditorView {
    return EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-content')!)!;
}

beforeEach(async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatHostProvider host={{}}>
                    <ChatScopeContext.Provider value={scope}>
                        <Field />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            </UIProvider>
        )
    );
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
});

test('a press on the space beside the footer writes at the end of the prompt, and one on its button does not', async () => {
    await act(async () => editor().dispatch({ changes: { from: 0, insert: 'Hello' } }));

    const press = async (target: Element): Promise<boolean> => {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
        await act(async () => target.dispatchEvent(event));

        return event.defaultPrevented;
    };

    expect(await press(container.querySelector('button')!)).toBe(false);
    expect(await press(container.querySelector('[data-testid="space"]')!)).toBe(true);
    expect(editor().state.selection.main.head).toBe('Hello'.length);
});

test('with the commands open, Escape closes them and Shift+Enter adds a line', async () => {
    const press = async (init: KeyboardEventInit): Promise<void> => {
        await act(async () => editor().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
    };

    await act(async () => editor().dispatch(editor().state.replaceSelection('/re'), { userEvent: 'input.type' }));
    expect(container.querySelector('[role="option"]')?.textContent).toContain('report');
    await press({ key: 'Escape' });
    expect(container.querySelector('[role="option"]')).toBeNull();

    await act(async () => editor().dispatch(editor().state.replaceSelection('p'), { userEvent: 'input.type' }));
    expect(container.querySelector('[role="option"]')).not.toBeNull();
    await press({ key: 'Enter', shiftKey: true });
    expect(editor().state.doc.toString()).toBe('/rep\n');
});

test('the picker opens outside the card, which would cut it off', async () => {
    await act(async () => editor().dispatch(editor().state.replaceSelection('$re'), { userEvent: 'input.type' }));
    const option = container.querySelector('[role="option"]');
    expect(option?.textContent).toContain('report');

    const card = container.querySelector('[data-testid="space"]')!.parentElement!.parentElement!;
    expect(card.contains(editor().dom)).toBe(true);
    expect(card.contains(option)).toBe(false);
});
