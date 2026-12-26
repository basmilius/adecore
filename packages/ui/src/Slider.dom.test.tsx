import { beforeEach, describe, expect, test } from 'bun:test';
import { act, useState, type ReactNode } from 'react';
import { installFakeFormats, testPage } from './render.fixture.test.tsx';
import { Slider, type SliderProps } from './Slider.tsx';

installFakeFormats();

describe('a slider under the keyboard', () => {
    const { container, render } = testPage();
    let changes: number[];

    function Harness(props: Omit<SliderProps, 'value' | 'onValueChange' | 'label'> & { initial: number }) {
        const { initial, ...rest } = props;
        const [value, setValue] = useState(initial);

        return (
            <Slider
                {...rest}
                label="Agents"
                value={value}
                onValueChange={(next) => {
                    changes.push(next);
                    setValue(next);
                }}
            />
        );
    }

    const mount = async (node: ReactNode): Promise<HTMLInputElement> => {
        await render(node);

        const input = container.querySelector<HTMLInputElement>('input[type="range"]');

        if (input === null) {
            throw new Error('no range input');
        }

        return input;
    };

    const press = async (input: HTMLInputElement, key: string): Promise<void> => {
        await act(async () => {
            input.focus();
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    };

    beforeEach(() => {
        changes = [];
    });

    test('steps with the arrows, jumps a tenth of the range with Page Up and stops at the ends', async () => {
        const input = await mount(<Harness initial={8} min={0} max={20} />);
        await press(input, 'ArrowRight');
        await press(input, 'ArrowLeft');
        await press(input, 'ArrowLeft');
        await press(input, 'PageUp');
        await press(input, 'End');
        await press(input, 'ArrowRight');
        await press(input, 'Home');
        expect(changes).toEqual([9, 8, 7, 9, 20, 0]);
        expect(input.getAttribute('aria-valuetext')).toBe('0');
    });

    test('lands on a decimal step without drift', async () => {
        const input = await mount(<Harness initial={0.2} min={0} max={1} step={0.1} />);
        await press(input, 'ArrowRight');
        await press(input, 'ArrowRight');
        expect(changes).toEqual([0.3, 0.4]);
        expect(input.getAttribute('aria-valuetext')).toBe('0.4');
    });

    test('commits each key press with the value rounded like a change', async () => {
        const commits: number[] = [];
        const input = await mount(<Harness initial={0.2} min={0} max={1} step={0.1} onValueCommitted={(next) => commits.push(next)} />);
        await press(input, 'ArrowRight');
        await press(input, 'ArrowRight');
        expect(commits).toEqual([0.3, 0.4]);
    });
});
