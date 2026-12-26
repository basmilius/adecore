import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { usePromptSession } from './usePromptSession';

const PROMPTS = ['a', 'b'];

function Card({ send }: { send(prompt: string): Promise<void> }) {
    const session = usePromptSession({
        prompts: PROMPTS,
        idOf: (prompt) => prompt,
        pick: (waiting, activeId) => waiting.find((prompt) => prompt === activeId) ?? waiting[0] ?? null,
        disabled: false
    });

    const active = session.active!;

    return (
        <>
            <output>{`${active}: ${session.errorOf(active) ?? 'fine'}`}</output>
            <button onClick={() => session.setActive(active === 'a' ? 'b' : 'a')}>Page</button>
            <button onClick={() => void session.act(active, () => send(active))}>Send</button>
        </>
    );
}

test('an answer that fails while another prompt is in front still says so on its own card', async () => {
    const refusals = new Map<string, () => void>();
    const send = (prompt: string) => new Promise<void>((_resolve, reject) => refusals.set(prompt, () => reject(new Error(`${prompt} failed`))));
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    const press = (name: string) => act(async () => [...element.querySelectorAll('button')].find((button) => button.textContent === name)!.click());
    const shown = () => element.querySelector('output')!.textContent;

    try {
        await act(async () => root.render(<Card send={send} />));
        await press('Send');
        await press('Page');
        await act(async () => refusals.get('a')!());
        expect(shown()).toBe('b: fine');

        await press('Send');
        await act(async () => refusals.get('b')!());
        expect(shown()).toBe('b: b failed');

        await press('Page');
        expect(shown()).toBe('a: a failed');

        await press('Send');
        expect(shown()).toBe('a: fine');
    } finally {
        await act(async () => root.unmount());
        element.remove();
    }
});
