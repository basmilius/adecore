import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { mountReply } from './mounted-reply.fixture.test';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

test('picking a place sets the binding and a Choice sends it', async () => {
    const sent: Record<string, unknown>[] = [];

    const view = await mountReply(
        '$picked = ""\n<Map value={$picked}><Place lat={52.0907} lon={5.1214} value="dom">Domtoren</Place><Place lat={52.0849} lon={5.1181}>Oudegracht</Place>' +
            '<Place address="Station" value="station">Station</Place></Map><Choices><Choice context={"Plan around " + $picked}>Plan</Choice></Choices>',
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
        const rows = () => [...element.querySelectorAll<HTMLButtonElement>('li button')];

        expect(rows()).toHaveLength(2);
        expect(rows().map((row) => row.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
        await act(async () => rows()[1]!.click());
        expect(rows().map((row) => row.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
        const plan = [...element.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Plan'))!;
        await act(async () => plan.click());
        expect(sent).toEqual([{ $picked: 'station' }]);
        // An answered map keeps its places and offers none to pick.
        expect(element.querySelectorAll('li')).toHaveLength(3);
        expect(rows()).toHaveLength(0);
    } finally {
        await view.unmount();
    }
});
