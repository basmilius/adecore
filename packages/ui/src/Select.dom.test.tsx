import { describe, expect, test } from 'bun:test';
import { Play } from 'lucide-react';
import { act, useState } from 'react';
import { settle, testPage } from './render.fixture.test.tsx';
import { Select } from './Select.tsx';

describe('a select whose rows carry an action', () => {
    const { container, render } = testPage();
    let tried: string[];
    let picked: string[];

    function Harness({ searchable }: { searchable?: boolean }) {
        const [value, setValue] = useState('bar');

        return (
            <Select
                label="Pack"
                searchable={searchable}
                value={value}
                onValueChange={(next) => {
                    picked.push(next);
                    setValue(next);
                }}
                items={[
                    { value: 'none', label: 'none', separatorAfter: true },
                    ...['bar', 'glass'].map((pack) => ({
                        value: pack,
                        label: pack,
                        action: { icon: Play, label: `Play ${pack}`, run: () => void tried.push(pack) }
                    }))
                ]}
            />
        );
    }

    const open = async (searchable: boolean): Promise<void> => {
        tried = [];
        picked = [];
        await render(<Harness searchable={searchable} />);
        await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Pack"]')!.click());
        await settle();
    };

    const press = async (element: HTMLElement): Promise<void> => {
        await act(async () => {
            element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
            element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            element.click();
        });
        await settle();
    };

    test.each([
        ['plain', false],
        ['searchable', true]
    ])('the action of a %s row runs without picking the option or closing the list', async (_kind, searchable) => {
        await open(searchable);
        await press(document.querySelector<HTMLButtonElement>('button[aria-label="Play glass"]')!);

        expect(tried).toEqual(['glass']);
        expect(picked).toEqual([]);
        expect(document.querySelector('button[aria-label="Play bar"]')).not.toBeNull();
    });

    test('a press on the row itself still picks the option', async () => {
        await open(false);
        await press([...document.querySelectorAll<HTMLElement>('[role="option"]')].at(-1)!);

        expect(picked).toEqual(['glass']);
        expect(tried).toEqual([]);
    });

    test('a row that stands apart has a line under it, and only that row', async () => {
        await open(false);

        const separators = [...document.querySelectorAll('[role="separator"]')];

        expect(separators).toHaveLength(1);
        expect(separators[0]!.previousElementSibling?.textContent).toBe('none');
    });
});
