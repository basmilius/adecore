import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { Field } from './Field.tsx';
import { IconButton } from './IconButton.tsx';
import { Input } from './Input.tsx';
import * as Menu from './menu/index.parts.ts';
import { Tooltip } from './Tooltip.tsx';

let container: HTMLElement;
let root: Root;

// A browser draws between two listeners of one key press, which a dispatched event does not leave room for.
function drawBetweenListeners(): void {
    flushSync(() => {});
}

beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    document.body.addEventListener('keydown', drawBetweenListeners);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.removeEventListener('keydown', drawBetweenListeners);
    container.remove();
});

function render(node: ReactNode): Promise<void> {
    return act(async () => root.render(node));
}

function tooltip(): Element | null {
    return document.querySelector('[role="tooltip"]');
}

function pressEscape(): Promise<void> {
    return act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
}

test('one Escape closes the tooltip of a menu row and the menu', async () => {
    await render(
        <Menu.Root defaultOpen>
            <Menu.Trigger>Open</Menu.Trigger>
            <Menu.Popup>
                <Tooltip label="Hint">
                    <Menu.Item>Row</Menu.Item>
                </Tooltip>
            </Menu.Popup>
        </Menu.Root>
    );

    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.focus());
    expect(tooltip()?.textContent).toBe('Hint');

    await pressEscape();
    expect(tooltip()).toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
});

/* Whether an Escape gets past the tooltip to a listener of the app. */
async function escapeReachesWindow(): Promise<boolean> {
    let reached = false;

    const listen = () => {
        reached = true;
    };

    window.addEventListener('keydown', listen);
    await pressEscape();
    window.removeEventListener('keydown', listen);

    return reached;
}

test('an Escape on the tooltip of a menu without the focus stays with the tooltip', async () => {
    await render(
        <Menu.Root defaultOpen>
            <Menu.Trigger>Open</Menu.Trigger>
            <Menu.Popup>
                <Tooltip label="Hint" open>
                    <Menu.Item>Row</Menu.Item>
                </Tooltip>
            </Menu.Popup>
        </Menu.Root>
    );

    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    expect(tooltip()?.textContent).toBe('Hint');
    expect(await escapeReachesWindow()).toBe(false);
});

test('an Escape on the trigger of another menu stays with the tooltip', async () => {
    await render(
        <>
            <Menu.Root defaultOpen modal={false}>
                <Menu.Trigger>Open</Menu.Trigger>
                <Menu.Popup>
                    <Tooltip label="Hint" open>
                        <Menu.Item>Row</Menu.Item>
                    </Tooltip>
                </Menu.Popup>
            </Menu.Root>
            <Menu.Root>
                <Menu.Trigger id="other">Other</Menu.Trigger>
                <Menu.Popup>
                    <Menu.Item>Elsewhere</Menu.Item>
                </Menu.Popup>
            </Menu.Root>
        </>
    );

    await focus('#other');
    expect(document.activeElement?.id).toBe('other');
    expect(tooltip()?.textContent).toBe('Hint');
    expect(await escapeReachesWindow()).toBe(false);
});

test('an Escape on the trigger of the menu itself closes that menu', async () => {
    await render(
        <Menu.Root defaultOpen modal={false}>
            <Menu.Trigger id="own">Open</Menu.Trigger>
            <Menu.Popup>
                <Tooltip label="Hint" open>
                    <Menu.Item>Row</Menu.Item>
                </Tooltip>
            </Menu.Popup>
        </Menu.Root>
    );

    await focus('#own');
    await pressEscape();
    expect(document.querySelector('[role="menu"]')).toBeNull();
});

test('elsewhere an Escape closes the tooltip and nothing behind it', async () => {
    await render(
        <Tooltip label="Hint">
            <button type="button">Button</button>
        </Tooltip>
    );

    await act(async () => container.querySelector('button')!.focus());
    expect(tooltip()?.textContent).toBe('Hint');
    expect(await escapeReachesWindow()).toBe(false);
    expect(tooltip()).toBeNull();
});

/* What the trigger's description points at; an id without an element fails. */
function descriptions(trigger: Element): string[] {
    const ids = trigger.getAttribute('aria-describedby')?.split(' ') ?? [];

    return ids.map((id) => document.getElementById(id)!.textContent);
}

function focus(selector: string): Promise<void> {
    return act(async () => container.querySelector<HTMLElement>(selector)!.focus());
}

test('an open tooltip describes its trigger, a closed one does not', async () => {
    await render(
        <Tooltip label="Sign in first">
            <button type="button">Work</button>
        </Tooltip>
    );

    const button = container.querySelector('button')!;
    expect(button.hasAttribute('aria-describedby')).toBe(false);

    await focus('button');
    expect(button.getAttribute('aria-describedby')).toBe(tooltip()!.id);
    expect(descriptions(button)).toEqual(['Sign in first']);

    await pressEscape();
    expect(tooltip()).toBeNull();
    expect(button.hasAttribute('aria-describedby')).toBe(false);
});

test('a trigger keeps the description it has', async () => {
    await render(
        <>
            <p id="own">Own</p>
            <Tooltip label="Hint">
                <button type="button" aria-describedby="own">
                    Button
                </button>
            </Tooltip>
        </>
    );

    const button = container.querySelector('button')!;
    await focus('button');
    expect(descriptions(button)).toEqual(['Own', 'Hint']);

    await pressEscape();
    expect(descriptions(button)).toEqual(['Own']);
});

test('an input keeps the hint of its field', async () => {
    await render(
        <Field label="Branch" hint="No spaces">
            <Tooltip label="Hint">
                <Input />
            </Tooltip>
        </Field>
    );

    await focus('input');
    expect(descriptions(container.querySelector('input')!)).toEqual(['No spaces', 'Hint']);
});

test('a tooltip around an input leaves the label of its field on it, and an id of its own too', async () => {
    await render(
        <>
            <Field label="Branch">
                <Tooltip label="Hint">
                    <Input />
                </Tooltip>
            </Field>
            <Field label="Path">
                <Tooltip label="Hint">
                    <Input id="own" />
                </Tooltip>
            </Field>
        </>
    );

    const [branch, path] = [...container.querySelectorAll('input')];
    expect(container.querySelector('label')!.htmlFor).toBe(branch!.id);
    expect(path!.id).toBe('own');

    await act(async () => branch!.focus());
    expect(tooltip()?.textContent).toBe('Hint');
});

test('an error the field gets while the tooltip is open joins its description', async () => {
    // The tooltip is not drawn again with the field, as with an element an app keeps.
    const control = (
        <Tooltip label="Hint">
            <Input />
        </Tooltip>
    );

    function Branch() {
        const [taken, setTaken] = useState(false);

        return (
            <>
                <Field label="Branch" error={taken && 'Taken'}>
                    {control}
                </Field>
                <button type="button" onClick={() => setTaken(!taken)} />
            </>
        );
    }

    await render(<Branch />);
    await focus('input');
    const input = container.querySelector('input')!;
    expect(descriptions(input)).toEqual(['Hint']);

    const toggle = container.querySelector('button')!;
    await act(async () => toggle.click());
    expect(descriptions(input)).toEqual(['Taken', 'Hint']);

    await act(async () => toggle.click());
    expect(descriptions(input)).toEqual(['Hint']);
});

test('a label that repeats the name of its trigger is no description', async () => {
    await render(
        <>
            <Tooltip label="Prop" name>
                <button type="button" id="prop" />
            </Tooltip>
            <Tooltip label="Text">
                <button type="button" id="text">
                    Text
                </button>
            </Tooltip>
            <span id="words">Labelled</span>
            <Tooltip label="Labelled">
                <button type="button" id="labelled" aria-labelledby="words" />
            </Tooltip>
            <IconButton id="icon" label="Icon" />
            <Tooltip label="Submit">
                <button type="button" id="mark">
                    <span aria-hidden="true">✓</span> Submit
                </button>
            </Tooltip>
            <label>
                Email
                <Tooltip label="Email">
                    <input id="field" />
                </Tooltip>
            </label>
            <label>
                Role
                <Tooltip label="Role">
                    <select id="choice">
                        <option>Admin</option>
                    </select>
                </Tooltip>
            </label>
            <Tooltip label="Photo">
                <button type="button" id="image">
                    <img alt="Photo" />
                </button>
            </Tooltip>
        </>
    );

    for (const [id, label] of [
        ['mark', 'Submit'],
        ['field', 'Email'],
        ['choice', 'Role'],
        ['image', 'Photo'],
        ['prop', 'Prop'],
        ['text', 'Text'],
        ['labelled', 'Labelled'],
        ['icon', 'Icon']
    ]) {
        await focus(`#${id}`);
        expect(tooltip()?.textContent).toBe(label);
        expect(container.querySelector(`#${id}`)!.hasAttribute('aria-describedby')).toBe(false);
    }
});

test('beside a repeated name only the key is the description', async () => {
    await render(<IconButton label="Refresh" kbd="Shift skips the cache" />);

    await focus('button');
    expect(descriptions(container.querySelector('button')!)).toEqual(['Shift skips the cache']);
});

test('the description follows a label that changes while the tooltip is open', async () => {
    const hint = (label: string) => (
        <Tooltip label={label} open>
            <button type="button">Copy</button>
        </Tooltip>
    );

    await render(hint('Copy'));
    const button = container.querySelector('button')!;
    expect(button.hasAttribute('aria-describedby')).toBe(false);

    await render(hint('Copies the path'));
    expect(descriptions(button)).toEqual(['Copies the path']);

    await render(hint('Copy'));
    expect(button.hasAttribute('aria-describedby')).toBe(false);
});

test('the description follows a label that draws itself again', async () => {
    const listeners = new Set<() => void>();
    let words = 'Save';

    function Words() {
        return useSyncExternalStore(
            (onChange) => {
                listeners.add(onChange);

                return () => listeners.delete(onChange);
            },
            () => words
        );
    }

    await render(
        <Tooltip label={<Words />} open>
            <button type="button">Save</button>
        </Tooltip>
    );

    const button = container.querySelector('button')!;
    expect(button.hasAttribute('aria-describedby')).toBe(false);

    await act(async () => {
        words = 'Saves in the project';
        listeners.forEach((changed) => changed());
    });

    expect(descriptions(button)).toEqual(['Saves in the project']);
});

test('a tooltip without a trigger opens on its anchor and describes nothing', async () => {
    await render(<Tooltip label="Hint" open anchor={{ getBoundingClientRect: () => new DOMRect(0, 0, 0, 0) }} />);

    expect(tooltip()?.textContent).toBe('Hint');
    expect(document.querySelector('[aria-describedby]')).toBeNull();
});
