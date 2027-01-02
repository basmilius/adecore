import { firstDayOfWeek } from './format/week.ts';

/* Days as `2027-01-04`, with no time and no zone: what a day means is up to whoever names it. */

const DAY_MS = 86_400_000;

function momentOf(day: string): number {
    return Date.parse(`${day}T00:00:00Z`);
}

/* The day as an instant in UTC, for a formatter that writes UTC. */
export function dateOfDay(day: string): Date {
    return new Date(momentOf(day));
}

export function addDays(day: string, count: number): string {
    return new Date(momentOf(day) + count * DAY_MS).toISOString().slice(0, 10);
}

export function daysFrom(from: string, to: string): number {
    return Math.round((momentOf(to) - momentOf(from)) / DAY_MS);
}

/* Every day from `min` up to and including `max`. */
export function daysBetween(min: string, max: string): string[] {
    return Array.from({ length: Math.max(0, daysFrom(min, max) + 1) }, (_, index) => addDays(min, index));
}

/* The first day of the week of `day`, as the region counts weeks. */
export function startOfWeek(day: string, locale: string): string {
    return addDays(day, -((dateOfDay(day).getUTCDay() - firstDayOfWeek(locale) + 7) % 7));
}
