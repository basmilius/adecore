import { describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { DayStrip } from './DayStrip.tsx';
import { installFakeFormats, press, testPage } from './render.fixture.test.tsx';

describe('a strip of days', () => {
    installFakeFormats();
    const { container, render } = testPage();

    function Harness({ initial, picked = () => {} }: { initial: string; picked?: (day: string) => void }) {
        const [day, setDay] = useState(initial);

        return (
            <DayStrip
                label="Day"
                today="2027-01-07"
                min="2026-12-28"
                max="2027-01-31"
                marks={{ '2027-01-05': { tone: 'error', label: 'a run failed' } }}
                value={day}
                onValueChange={(next) => {
                    picked(next);
                    setDay(next);
                }}
            />
        );
    }

    const checked = (): HTMLElement => container.querySelector<HTMLElement>('[aria-checked="true"]')!;

    test('names a day with what its dot says, and is one tab stop', async () => {
        await render(<Harness initial="2027-01-07" />);
        expect(container.querySelector('[data-day="2027-01-05"]')?.getAttribute('aria-label')).toBe('Tuesday, January 5, a run failed');
        expect(checked().getAttribute('aria-label')).toBe('Thursday, January 7, Today');
        expect(container.querySelectorAll('[role="radio"][tabindex="0"]')).toHaveLength(1);
    });

    test('walks the days and the weeks with the keyboard, and stops at both ends', async () => {
        const picked: string[] = [];
        await render(<Harness initial="2027-01-07" picked={(day) => picked.push(day)} />);
        checked().focus();
        await press('ArrowLeft');
        await press('PageDown');
        await press('ArrowRight');
        expect(picked).toEqual(['2027-01-06', '2027-01-13', '2027-01-14']);
        expect(document.activeElement).toBe(checked());

        for (let week = 0; week < 4; week++) {
            await press('PageDown');
        }

        expect(checked().dataset.day).toBe('2027-01-31');
    });

    test('offers the way back to today only from another day', async () => {
        await render(<Harness initial="2027-01-07" />);
        const today = (): HTMLButtonElement | undefined =>
            [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Today');
        expect(today()).toBeUndefined();
        checked().focus();
        await press('ArrowRight');
        expect(today()).toBeDefined();
    });
});
