import { describe, expect, test } from 'bun:test';
import { addDays, daysBetween, daysFrom, startOfWeek } from './day-strip.ts';

describe('days without a time', () => {
    test('counts over a month, a year and the day the clocks change', () => {
        expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
        expect(daysFrom('2026-12-28', '2027-01-04')).toBe(7);
        expect(daysBetween('2027-02-27', '2027-03-01')).toEqual(['2027-02-27', '2027-02-28', '2027-03-01']);
    });

    test('starts a week on the day the region does', () => {
        expect(startOfWeek('2027-01-07', 'nl-NL')).toBe('2027-01-04');
        expect(startOfWeek('2027-01-07', 'en-US')).toBe('2027-01-03');
        expect(startOfWeek('2027-01-04', 'nl-NL')).toBe('2027-01-04');
    });
});
