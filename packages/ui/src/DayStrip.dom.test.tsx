import { describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { DayStrip } from './DayStrip.tsx';
import { installFakeFormats, press, testPage } from './render.fixture.test.tsx';

describe('a strip of days', () => {
    installFakeFormats();
    const { container, render, unmount } = testPage();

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

    test('forgets a press that was let go outside the strip', async () => {
        await render(<Harness initial="2027-01-07" />);
        const strip = container.querySelector<HTMLElement>('[role="radiogroup"]')!;
        const move = (type: string, clientX: number, buttons: number): Promise<void> =>
            act(async () => void strip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse', button: 0, buttons, clientX })));
        await move('pointerdown', 100, 1);
        await move('pointermove', 60, 0);
        await move('pointermove', 20, 1);
        expect(strip.hasAttribute('data-dragging')).toBe(false);
    });

    test('goes away cleanly in a browser whose scrolling hands back a promise', async () => {
        const { scrollTo } = Element.prototype;
        Element.prototype.scrollTo = (() => Promise.resolve()) as never;

        try {
            await render(<Harness initial="2027-01-07" />);
            await unmount();
            expect(container.childElementCount).toBe(0);
        } finally {
            Element.prototype.scrollTo = scrollTo;
        }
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
