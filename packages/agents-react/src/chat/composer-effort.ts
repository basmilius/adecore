import { createComposerRegistry } from './composer-registry';
import type { EffortStep } from './logic/effort';

type Stepper = (step: EffortStep) => void;

/*
 * A command outside the composer, such as a menu row or a shortcut of the app, steps the reasoning effort
 * of a chat whose composer is on screen. Keyed with the scope's `keyOf`, like `sendFromComposer`.
 */
const steppers = createComposerRegistry<Stepper>();

export function registerEffortStepper(key: string, stepper: Stepper): () => void {
    return steppers.register(key, stepper);
}

/* False when that chat has no composer on screen. At either end of the model's efforts the composer says so and nothing changes. */
export function stepEffortFromComposer(key: string, step: EffortStep): boolean {
    const stepper = steppers.latest(key);

    if (stepper === undefined) {
        return false;
    }

    stepper(step);

    return true;
}
