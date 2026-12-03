import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { skipBuiltInHandler } from '../part-props.ts';
import { TabsList, TabsPanel, TabsRoot, TabsTab } from './parts.tsx';

type View = 'team' | 'notes';

let container: HTMLDivElement;
let root: Root;
let changes: View[];

function Board({ skipNotes = false }: { skipNotes?: boolean }) {
    const [view, setView] = useState<View>('team');

    return (
        <TabsRoot
            value={view}
            onValueChange={(next) => {
                changes.push(next);
                setView(next);
            }}
        >
            <TabsList unstyled aria-label="Board" className="row">
                <TabsTab unstyled value="team" className="tab">
                    Team
                </TabsTab>
                <TabsTab
                    unstyled
                    value="notes"
                    className="tab"
                    onClick={(event) => {
                        if (skipNotes) {
                            skipBuiltInHandler(event);
                        }
                    }}
                >
                    Notes
                </TabsTab>
            </TabsList>
            <TabsPanel value="team">Members</TabsPanel>
            <TabsPanel value="notes">Pinned notes</TabsPanel>
        </TabsRoot>
    );
}

const tabs = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[role="tab"]')];

beforeEach(() => {
    changes = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
});

test('an unstyled list and tab keep only the caller’s classes and say the picked tab with data-active', async () => {
    await act(async () => root.render(<Board />));

    expect(container.querySelector('[role="tablist"]')?.className).toBe('row');
    expect(tabs().map((tab) => tab.className)).toEqual(['tab', 'tab']);
    expect(tabs().map((tab) => tab.hasAttribute('data-active'))).toEqual([true, false]);

    await act(async () => tabs()[1]!.click());

    expect(changes).toEqual(['notes']);
    expect(tabs().map((tab) => tab.hasAttribute('data-active'))).toEqual([false, true]);
    expect(container.textContent).toContain('Pinned notes');
});

test('a click whose handler skips the tab’s own handler picks nothing', async () => {
    await act(async () => root.render(<Board skipNotes />));
    await act(async () => tabs()[1]!.click());

    expect(changes).toEqual([]);
    expect(tabs().map((tab) => tab.hasAttribute('data-active'))).toEqual([true, false]);
});
