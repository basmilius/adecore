/* The functions told when something changed. A notify goes over a copy, so a listener may leave while it is told. */
export class Listeners {
    private readonly listeners = new Set<() => void>();

    /* Answers how to leave again. */
    add(listener: () => void): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    notify(): void {
        for (const listener of [...this.listeners]) {
            listener();
        }
    }
}
