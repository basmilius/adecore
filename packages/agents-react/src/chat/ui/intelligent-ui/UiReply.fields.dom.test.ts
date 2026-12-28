import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { mountReply, type } from './mounted-reply.fixture.test';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

test('a text field keeps what is typed up to its limit, and a Choice carries it', async () => {
    const sent: Record<string, unknown>[] = [];

    const view = await mountReply(
        '$name = "Ada"\n<TextField value={$name} maxLength={8}>Name</TextField><Choices><Choice context={"Hello " + $name}>Send</Choice></Choices>',
        {
            intelligentUi: {
                sendChoice: async (_scope, payload) => {
                    sent.push(payload.values ?? {});

                    return 'sent';
                }
            }
        }
    );

    try {
        const { element } = view;
        const input = () => element.querySelector<HTMLInputElement>('input')!;

        expect(input().value).toBe('Ada');
        await act(async () => type(input(), 'Grace'));
        expect(input().value).toBe('Grace');
        expect(element.textContent).not.toContain('characters');
        await act(async () => type(input(), 'Grace H'));
        expect(element.textContent).toContain('7 of 8 characters');
        await act(async () => type(input(), 'Grace Hopper'));
        expect(input().value).toBe('Grace H');
        await act(async () => type(input(), 'Ada L'));
        const [send] = [...element.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Choices"] button')];
        await act(async () => send!.click());
        expect(sent).toEqual([{ $name: 'Ada L' }]);
        expect(input().disabled).toBe(true);
    } finally {
        await view.unmount();
    }
});
