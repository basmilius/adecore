import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as ContextMenu from '../context-menu/index.parts.ts';
import * as Menu from './index.parts.ts';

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

const log: string[] = [];

function BranchMenu() {
    const [branch, setBranch] = useState('main');

    return (
        <div onContextMenu={() => log.push('page heard the right click')}>
            <Menu.Root>
                <Menu.Trigger>Branches</Menu.Trigger>
                <Menu.Popup>
                    <Menu.RadioGroup
                        value={branch}
                        onValueChange={(next: string) => {
                            log.push(`checkout ${next}`);
                            setBranch(next);
                        }}
                    >
                        {['main', 'feature'].map((name) => (
                            <ContextMenu.Root key={name}>
                                <ContextMenu.Trigger className="contents">
                                    <Menu.RadioItem value={name}>{name}</Menu.RadioItem>
                                </ContextMenu.Trigger>
                                <ContextMenu.Popup>
                                    <ContextMenu.Item onClick={() => log.push(`copy ${name}`)}>Copy {name}</ContextMenu.Item>
                                </ContextMenu.Popup>
                            </ContextMenu.Root>
                        ))}
                    </Menu.RadioGroup>
                </Menu.Popup>
            </Menu.Root>
        </div>
    );
}

function row(text: string, role: string): HTMLElement | null {
    return [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find((element) => element.textContent?.includes(text)) ?? null;
}

test('a radio row with a context menu of its own stays in its group, and a right click on it opens only its own menu', async () => {
    log.length = 0;
    await act(async () => root.render(<BranchMenu />));
    await act(async () => container.querySelector('button')!.click());

    expect(row('main', 'menuitemradio')?.getAttribute('aria-checked')).toBe('true');
    expect(row('feature', 'menuitemradio')?.getAttribute('aria-checked')).toBe('false');

    const rightClick = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 10, clientY: 10 });
    await act(async () => row('feature', 'menuitemradio')!.dispatchEvent(rightClick));

    expect(rightClick.defaultPrevented).toBe(true);
    await act(async () => row('Copy feature', 'menuitem')!.click());

    await act(async () => row('feature', 'menuitemradio')!.click());

    expect(log).toEqual(['page heard the right click', 'copy feature', 'checkout feature']);
});
