import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Checkbox } from './Checkbox.tsx';
import { ChoiceCards } from './ChoiceCards.tsx';
import { Switch } from './Switch.tsx';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
});

const changes: string[] = [];

function Toggles() {
    const [on, setOn] = useState(false);
    const [picked, setPicked] = useState(false);
    const [place, setPlace] = useState('here');

    return (
        <form>
            <Switch
                label="Sync"
                checked={on}
                onCheckedChange={(next) => {
                    changes.push(`switch ${next}`);
                    setOn(next);
                }}
            />
            <Checkbox
                label="Include"
                checked={picked}
                onCheckedChange={(next) => {
                    changes.push(`checkbox ${next}`);
                    setPicked(next);
                }}
            />
            <ChoiceCards
                label="Where"
                value={place}
                onValueChange={(next) => {
                    changes.push(`choice ${next}`);
                    setPlace(next);
                }}
                choices={[
                    { value: 'here', title: 'Here', description: 'This folder' },
                    { value: 'there', title: 'There', description: 'Another folder' }
                ]}
            />
        </form>
    );
}

async function press(target: Element, key: string): Promise<void> {
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    });
}

test('a switch, a checkbox and a choice card are no buttons of their form, and still flip by pointer and key', async () => {
    changes.length = 0;
    await act(async () => root.render(<Toggles />));

    const toggle = container.querySelector<HTMLElement>('[role="switch"]')!;
    const box = container.querySelector<HTMLElement>('[role="checkbox"]')!;
    const cards = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];

    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect([toggle, box, ...cards].map((element) => element.tagName)).toEqual(['SPAN', 'SPAN', 'SPAN', 'SPAN']);

    await act(async () => toggle.click());
    await press(toggle, ' ');
    await act(async () => box.click());
    await press(box, ' ');
    await act(async () => cards[1]!.click());
    await press(cards[1]!, 'ArrowLeft');

    expect(changes).toEqual(['switch true', 'switch false', 'checkbox true', 'checkbox false', 'choice there', 'choice here']);
});
