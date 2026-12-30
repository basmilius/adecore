import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chatsByDay, dayNumber } from './chat-days';

const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

beforeEach(() => {
    process.env.TZ = 'Europe/Amsterdam';
});

afterEach(() => {
    process.env.TZ = zone;
});

/* The day each moment gets, by the clock on the wall of the person reading. */
function daysAt(now: string, ...moments: string[]): string[] {
    const today = dayNumber(new Date(now));

    return moments.map((moment) => chatsByDay([{ createdAt: new Date(moment) }], { today })[0]!.day);
}

describe('chatsByDay', () => {
    test('counts calendar days, not periods of 24 hours', () => {
        expect(daysAt('2026-06-10T00:01', '2026-06-10T00:00', '2026-06-09T23:59', '2026-06-08T23:59')).toEqual(['today', 'yesterday', 'thisWeek']);
        expect(daysAt('2026-06-10T23:59', '2026-06-10T00:00', '2026-06-09T00:00')).toEqual(['today', 'yesterday']);
    });

    test('ends this week after six days', () => {
        expect(daysAt('2026-06-10T12:00', '2026-06-04T00:00', '2026-06-03T23:59')).toEqual(['thisWeek', 'earlier']);
    });

    test('keeps a day of 23 or 25 hours one day', () => {
        expect(daysAt('2026-03-30T00:01', '2026-03-29T00:00', '2026-03-28T23:59')).toEqual(['yesterday', 'thisWeek']);
        expect(daysAt('2026-10-26T00:01', '2026-10-25T00:00', '2026-10-24T23:59')).toEqual(['yesterday', 'thisWeek']);
        expect(daysAt('2026-10-25T23:59', '2026-10-25T00:00', '2026-10-24T23:59')).toEqual(['today', 'yesterday']);
    });

    test('goes by the zone of the person reading', () => {
        const createdAt = new Date('2026-06-09T22:30Z');
        const now = new Date('2026-06-10T10:00Z');
        const day = (): string => chatsByDay([{ createdAt }], { today: dayNumber(now) })[0]!.day;

        expect(day()).toBe('today');
        process.env.TZ = 'America/New_York';
        expect(day()).toBe('yesterday');
    });

    test('puts a chat from a clock that runs ahead under today', () => {
        expect(daysAt('2026-06-10T23:59', '2026-06-11T00:01')).toEqual(['today']);
    });
});
