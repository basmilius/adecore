/* The spinner's and the `animate-spin` of the theme are the library's; an app adds its own with `syncAnimations`. */
const names = new Set<string>(['spinner-turn', 'spinner-precess', 'spin']);

/* The interval every listed animation steps at. */
const STEP_MS = 1000 / 15;

/* The animations this module moves, each with its element. */
const running = new Map<Animation, Element>();

let started = false;
let ticking = false;

/* What an `animationstart` hands the listener: the target is an element, which a test fakes without a DOM. */
interface AnimationStart {
    readonly animationName: string;
    readonly target: EventTarget | null;
}

function isCssAnimation(animation: Animation): animation is CSSAnimation {
    return 'animationName' in animation;
}

/* Adds looping animations by their `@keyframes` name. A one-off animation does not belong here: on the
   shared clock it would start long over. Neither does one that restarts on purpose, such as a caret's blink. */
export function syncAnimations(added: readonly string[]): void {
    for (const name of added) {
        names.add(name);
    }
}

/* Just past the start of a step, so rounding never leaves an animation on the step before. */
function stepAt(now: number): number {
    return Math.floor(now / STEP_MS) * STEP_MS + 1;
}

function tick(): void {
    const time = stepAt(performance.now());

    for (const [animation, element] of running) {
        // Without a time its styles ended it, and setting one would bring it back. `playState` says the same, but has the browser compute styles first.
        if (!element.isConnected || animation.currentTime === null) {
            running.delete(animation);
        } else {
            animation.currentTime = time;
        }
    }

    ticking = running.size > 0;

    if (ticking) {
        schedule();
    }
}

function schedule(): void {
    ticking = true;
    // A timer counts whole milliseconds, so one rounded down would fire just before the step and then again on it.
    setTimeout(tick, Math.ceil(STEP_MS - (performance.now() % STEP_MS)) + 1);
}

/* Takes a listed animation that just started off the browser's clock and onto the shared one. Its own
   delay still applies. */
export function takeAnimation({ animationName, target }: AnimationStart): void {
    if (!names.has(animationName) || target === null || !('getAnimations' in target)) {
        return;
    }

    const element = target as Element;

    for (const animation of element.getAnimations()) {
        if (isCssAnimation(animation) && animation.animationName === animationName && !running.has(animation)) {
            animation.pause();
            animation.currentTime = stepAt(performance.now());
            running.set(animation, element);
        }
    }

    if (running.size > 0 && !ticking) {
        schedule();
    }
}

/* `steps()` limits what changes on screen, not the work behind it: a running animation still has the
   browser compute its styles on every frame of the display. So a listed animation is paused and one
   timer moves all of them, fifteen times a second and in the same frame, whatever mounted when.

   On `animationstart` and not on mount, so nothing reads styles in a commit; the first step may show in
   its own phase before it moves onto the grid. `UIProvider` starts it; a second call does nothing. */
export function startSyncedAnimations(): void {
    if (started) {
        return;
    }

    started = true;
    document.addEventListener('animationstart', takeAnimation, { capture: true, passive: true });
}
