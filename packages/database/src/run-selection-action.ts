import { messageOf } from '@adecore/ui';
import type { TFunction } from 'i18next';
import type { DatabaseNotice } from './actions.ts';

/*
 * Runs what an app does with a selection. `run` may be an async function, whose failure becomes a notice, since
 * nobody else waits for it. Without a place for notices it goes to the console.
 */
export async function runSelectionAction(
    run: () => unknown,
    onNotice: ((notice: DatabaseNotice) => void) | undefined,
    t: TFunction<'database'>
): Promise<void> {
    try {
        await run();
    } catch (error) {
        if (onNotice === undefined) {
            console.error(error);

            return;
        }

        onNotice({ tone: 'error', title: t('grid.selectionActionFailed'), description: messageOf(error) });
    }
}
