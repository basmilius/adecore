/* Reads what it needs of the layout and returns what writes the outcome. */
export type Measure = () => Write;

/* Changes the page, and returns another measure when what it wrote decides a size only the page can tell. */
export type Write = () => Measure | null;

const due = new Set<Measure>();

/* Every measure reads before any of them writes, so the browser lays the page out once for all of them. */
export function measureNow(measures: Iterable<Measure>): void {
    let next = [...measures];

    while (next.length > 0) {
        const writes = next.map((measure) => measure());
        next = writes.map((write) => write()).filter((measure) => measure !== null);
    }
}

function flush(): void {
    const measures = [...due];
    due.clear();
    measureNow(measures);
}

/*
 * Runs `measure` together with every other one asked for in the same task, after the code that is running and
 * before the browser paints. Asking twice measures once.
 */
export function measureSoon(measure: Measure): void {
    if (due.size === 0) {
        queueMicrotask(flush);
    }

    due.add(measure);
}

export function forgetMeasure(measure: Measure): void {
    due.delete(measure);
}
