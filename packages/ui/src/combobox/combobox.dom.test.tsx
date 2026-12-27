import { describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import { act, useState, type ComponentProps, type ReactNode } from 'react';
import { CommandPalette, UIProvider } from '../index.ts';
import { testPage, type } from '../render.fixture.test.tsx';

const FRUITS = ['Apple', 'Apricot', 'Banana'];

function Palette({
    onRun,
    onOpenChange,
    listProps,
    highlightItemOnHover,
    complete
}: {
    onRun(fruit: string): void;
    onOpenChange(open: boolean): void;
    listProps?: Pick<ComponentProps<typeof CommandPalette.List>, 'onFocus' | 'onFocusCapture'>;
    highlightItemOnHover?: boolean;
    complete?: string;
}) {
    const [query, setQuery] = useState('');

    return (
        <CommandPalette.Root open onOpenChange={onOpenChange} items={FRUITS} value={query} onValueChange={setQuery} highlightItemOnHover={highlightItemOnHover}>
            <CommandPalette.Popup>
                <CommandPalette.Input
                    aria-label="Jump to"
                    trailing={
                        complete !== undefined && (
                            <button type="button" onClick={() => setQuery(complete)}>
                                Complete
                            </button>
                        )
                    }
                />
                <CommandPalette.Empty>Nothing matches</CommandPalette.Empty>
                <CommandPalette.List {...listProps}>
                    {(fruit: string) => (
                        <CommandPalette.Item key={fruit} value={fruit} onClick={() => onRun(fruit)}>
                            {fruit}
                        </CommandPalette.Item>
                    )}
                </CommandPalette.List>
            </CommandPalette.Popup>
        </CommandPalette.Root>
    );
}

function key(target: Element, name: string): void {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
}

function highlighted(): string[] {
    return [...document.querySelectorAll('[role="option"][data-highlighted]')].map((row) => row.textContent ?? '');
}

describe('a combobox and a command palette', () => {
    const { render } = testPage();

    const mount = async (node: ReactNode): Promise<void> => {
        await render(<UIProvider i18n={i18next}>{node}</UIProvider>);
    };

    test('opens a palette with the focus in its field and the first row highlighted, which Enter runs', async () => {
        const runs: string[] = [];
        await mount(<Palette onRun={(fruit) => runs.push(fruit)} onOpenChange={() => {}} />);
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Jump to"]')!;
        expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Command palette');
        // The dialog moves the focus in after it mounts, not during the render.
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(document.activeElement === input).toBe(true);
        await act(async () => type(input, 'ban'));
        expect(highlighted()).toEqual(['Banana']);
        await act(async () => key(input, 'Enter'));
        expect(runs).toEqual(['Banana']);
    });

    test('returns focus to the field when the highlighted palette row receives focus', async () => {
        const focusEvents: string[] = [];

        await mount(
            <Palette
                onRun={() => {}}
                onOpenChange={() => {}}
                listProps={{
                    onFocusCapture: (event) => {
                        focusEvents.push('capture');
                        expect(document.activeElement === event.target).toBe(true);
                    },
                    onFocus: (event) => {
                        focusEvents.push('bubble');
                        expect(document.activeElement === event.target).toBe(true);
                    }
                }}
            />
        );

        const field = document.querySelector<HTMLInputElement>('input[aria-label="Jump to"]')!;
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        await act(async () => key(field, 'ArrowDown'));
        const row = document.querySelector<HTMLElement>('[role="option"][data-highlighted]')!;
        expect(row.textContent).toBe('Apricot');

        await act(async () => {
            row.focus();
            expect(document.activeElement === field).toBe(true);
        });

        expect(document.activeElement === field).toBe(true);
        expect(highlighted()).toEqual(['Apricot']);
        expect(focusEvents).toEqual(['capture', 'bubble']);
    });

    test.each([true, false])('highlights a focused palette row when highlightItemOnHover is %s', async (highlightItemOnHover) => {
        const runs: string[] = [];
        await mount(<Palette onRun={(fruit) => runs.push(fruit)} onOpenChange={() => {}} highlightItemOnHover={highlightItemOnHover} />);
        const field = document.querySelector<HTMLInputElement>('input[aria-label="Jump to"]')!;
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        await act(async () => key(field, 'ArrowDown'));
        const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')][2]!;
        expect(highlighted()).toEqual(['Apricot']);

        await act(async () => {
            row.focus();
            expect(document.activeElement === field).toBe(true);
        });

        expect(highlighted()).toEqual(['Banana']);
        expect(field.getAttribute('aria-activedescendant')).toBe(row.id);
        await act(async () => key(field, 'Enter'));
        expect(runs).toEqual(['Banana']);
    });

    test('keeps pointer highlighting disabled when highlightItemOnHover is false', async () => {
        await mount(<Palette onRun={() => {}} onOpenChange={() => {}} highlightItemOnHover={false} />);
        const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')][2]!;
        await act(async () => row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 })));
        expect(highlighted()).toEqual(['Apple']);
    });

    test('highlights the first row again when the app sets the query', async () => {
        const runs: string[] = [];
        await mount(<Palette onRun={(fruit) => runs.push(fruit)} onOpenChange={() => {}} complete="a" />);
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Jump to"]')!;
        await act(async () => key(input, 'ArrowDown'));
        expect(highlighted()).toEqual(['Apricot']);
        await act(async () => document.querySelector<HTMLButtonElement>('button')!.click());
        expect(input.value).toBe('a');
        expect(highlighted()).toEqual(['Apple']);
        await act(async () => key(input, 'Enter'));
        expect(runs).toEqual(['Apple']);
    });
});
