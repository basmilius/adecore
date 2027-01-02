import type { LanguageContext } from './language-context.ts';
import { Refresher } from './refresher.ts';
import type { Timers } from './timers.ts';

/*
 * Asks the servers for something of the whole document: once it is open, a moment after the last edit, and
 * whenever what the servers offer changes. An edit clears the answer at once, since its ranges point into a
 * text that is gone; an answer for an older text is dropped.
 */
export class DocumentQuery<Value> {
    private readonly refresher: Refresher;

    constructor(
        language: LanguageContext,
        timers: Timers,
        delay: number,
        ask: (signal: AbortSignal) => Promise<Value | null>,
        apply: (value: Value | null) => void
    ) {
        this.refresher = new Refresher(
            async (signal) => {
                const value = await ask(signal);

                if (!signal.aborted) {
                    apply(value);
                }
            },
            delay,
            timers
        );

        const offs = [
            language.onProvidersChanged(() => this.run()),
            language.editor.onTextChange(() => {
                this.refresher.cancel();
                apply(null);
                this.refresher.later();
            })
        ];

        language.onDispose(() => {
            this.refresher.dispose();

            for (const off of offs) {
                off();
            }
        });
    }

    /* Asks again now, as a refresh of the host does. */
    run(): void {
        this.refresher.now();
    }
}
