interface FailedOpen {
    readonly error: unknown;
    renew(): void;
}

const failedOpens = new Set<FailedOpen>();

/* `renew` makes the component load again. It waits for `renewFailedOpens`: React renders a failed component again before a boundary has its error, and would load forever. */
export function noteFailedOpen(error: unknown, renew: () => void): void {
    failedOpens.add({ error, renew });
}

/* Called once a boundary has committed the error, so the next mount loads the module again. */
export function renewFailedOpens(error: unknown): void {
    for (const failed of failedOpens) {
        if (failed.error === error) {
            failedOpens.delete(failed);
            failed.renew();
        }
    }
}
