export type ChatDay = 'today' | 'yesterday' | 'thisWeek' | 'earlier';

const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * The number of the calendar day a moment falls on for the person reading. The date is counted in UTC,
 * where every day lasts as long, so a day of 23 or 25 hours is still one day.
 */
export function dayNumber(at: Date | number): number {
    const date = new Date(at);

    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

/* The year a `dayNumber` falls in. */
export function yearOf(day: number): number {
    return new Date(day * DAY_MS).getUTCFullYear();
}

function dayOf(age: number): ChatDay {
    if (age <= 0) {
        return 'today';
    }

    if (age === 1) {
        return 'yesterday';
    }

    return age < 7 ? 'thisWeek' : 'earlier';
}

/* The chats under the day they started on, in the order they came. `today` is a `dayNumber`. */
export function chatsByDay<T extends { createdAt: Date | number }>(chats: readonly T[], { today }: { today: number }): { day: ChatDay; chats: T[] }[] {
    const days = new Map<ChatDay, T[]>();

    for (const chat of chats) {
        const day = dayOf(today - dayNumber(chat.createdAt));
        const started = days.get(day);

        if (started === undefined) {
            days.set(day, [chat]);
        } else {
            started.push(chat);
        }
    }

    return [...days].map(([day, started]) => ({ day, chats: started }));
}
