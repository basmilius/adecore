interface WeekLocale {
    getWeekInfo?(): { firstDay: number };
    weekInfo?: { firstDay: number };
}

/* The day a week starts on in a region, as ISO counts them: 7, a Sunday, in the United States and 1, a Monday, in most of Europe. */
export function firstDayOfWeek(locale: string): number {
    const region = new Intl.Locale(locale) as WeekLocale;

    return (region.getWeekInfo?.() ?? region.weekInfo)?.firstDay ?? 1;
}
