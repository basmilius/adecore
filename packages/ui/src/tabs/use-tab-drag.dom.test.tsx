import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useTabDrag } from './use-tab-drag.ts';

function pointer(type: string, clientX: number, buttons: number): Event {
    return Object.assign(new Event(type, { bubbles: true, cancelable: true }), { button: 0, buttons, pointerId: 1, clientX, clientY: 0 });
}

describe('dragging a tab', () => {
    let container: HTMLDivElement;
    let root: Root;
    let reordered: string[];

    function Strip({ keys }: { keys: readonly string[] }) {
        const { strip, insertion, tabProps } = useTabDrag({
            keys: () => keys,
            landingOf: (_, index) => index,
            onReorder: (key) => reordered.push(key)
        });

        return (
            <div ref={strip}>
                {keys.map((key) => (
                    <span key={key} {...tabProps(key)} />
                ))}
                {insertion !== null && <i />}
            </div>
        );
    }

    const show = async (keys: readonly string[]): Promise<void> => {
        await act(async () => root.render(<Strip keys={keys} />));
    };

    const send = async (key: string, event: Event): Promise<void> => {
        await act(async () => {
            container.querySelector(`[data-tab-key="${key}"]`)!.dispatchEvent(event);
        });
    };

    beforeEach(() => {
        reordered = [];
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
    });

    test('drops the tab where the line stands', async () => {
        await show(['a', 'b']);
        await send('a', pointer('pointerdown', 0, 1));
        await send('a', pointer('pointermove', 50, 1));
        expect(container.querySelector('i')).not.toBeNull();

        await send('a', pointer('pointerup', 50, 0));
        expect(container.querySelector('i')).toBeNull();
        expect(reordered).toEqual(['a']);
    });

    test('ends without a drop when the held tab is removed', async () => {
        await show(['a', 'b']);
        await send('a', pointer('pointerdown', 0, 1));
        await send('a', pointer('pointermove', 50, 1));
        await show(['b']);
        expect(container.querySelector('i')).toBeNull();

        await send('b', pointer('pointermove', 60, 0));
        await send('b', pointer('pointerup', 60, 0));
        expect(container.querySelector('i')).toBeNull();
        expect(reordered).toEqual([]);
    });
});
