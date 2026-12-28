/*
 * What the render tests and the render benchmark share: the fibers React keeps and an observer set off
 * by hand. Named as a test so the package does not ship it; it holds none.
 */

export interface Fiber {
    type: unknown;
    stateNode: unknown;
    flags: number;
    memoizedProps: Record<string, unknown> | null;

    /** How long the component's own function took the last time it ran, which only a tree under a `Profiler` records. */
    selfBaseDuration?: number;
    alternate: Fiber | null;
    child: Fiber | null;
    sibling: Fiber | null;
    return: Fiber | null;
}

// React's `PerformedWork`: set on a fiber whose function ran in the commit that built it, and left off one that bailed out.
const PERFORMED_WORK = 0b1;

export function nameOf(fiber: Fiber): string | null {
    return typeof fiber.type === 'function' ? (fiber.type as { name: string }).name : null;
}

/*
 * The components of a root that ran again in a commit, read from the flag React DevTools reads. A
 * `memo` that bailed out does not carry it, whatever props it was handed, and a component that ran on
 * a context alone does.
 */
export function renderTracker(container: object) {
    const key = Object.keys(container).find((name) => name.startsWith('__reactContainer$'))!;

    const current = (): Fiber => ((container as Record<string, Fiber>)[key]!.stateNode as { current: Fiber }).current;

    // Only a fiber without an alternate is mounting, so `again` tells a render again from a first one.
    const walk = (fiber: Fiber, again: boolean, ran: Fiber[]): void => {
        if ((fiber.alternate !== null) === again && (fiber.flags & PERFORMED_WORK) !== 0 && nameOf(fiber) !== null) {
            ran.push(fiber);
        }

        // A commit that did no work under a fiber leaves it the children of the commit before, whose flags are old.
        if (fiber.alternate !== null && fiber.alternate.child === fiber.child) {
            return;
        }

        for (let child = fiber.child; child !== null; child = child.sibling) {
            walk(child, again, ran);
        }
    };

    const find = (fiber: Fiber | null, name: string): Fiber | null => {
        for (let node = fiber; node !== null; node = node.sibling) {
            const found = nameOf(node) === name ? node : find(node.child, name);

            if (found !== null) {
                return found;
            }
        }

        return null;
    };

    const collect = (fiber: Fiber | null, names: Set<string>): void => {
        for (let node = fiber; node !== null; node = node.sibling) {
            const name = nameOf(node);

            if (name !== null) {
                names.add(name);
            }

            collect(node.child, names);
        }
    };

    return {
        /* The components that ran again in the commit being made. The flags are those of one commit, so call it from a `Profiler`'s `onRender`. */
        rendered(): Fiber[] {
            const rendered: Fiber[] = [];
            walk(current(), true, rendered);

            return rendered;
        },
        /* The components the commit being made drew for the first time. */
        mounted(): Fiber[] {
            const mounted: Fiber[] = [];
            walk(current(), false, mounted);

            return mounted;
        },
        /* The props of the first component of this name; more names look inside the one before. */
        propsOf(...path: string[]): Record<string, unknown> | null {
            let fiber: Fiber | null = current();

            for (const name of path) {
                fiber = find(fiber?.child ?? null, name);
            }

            return fiber?.memoizedProps ?? null;
        },
        names(): Set<string> {
            const names = new Set<string>();
            collect(current(), names);

            return names;
        }
    };
}

/* An observer set off by hand; the virtualizer measures its rows through it. */
export class ManualResizeObserver {
    static readonly all = new Set<ManualResizeObserver>();
    readonly targets = new Set<Element>();
    readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        ManualResizeObserver.all.add(this);
    }

    observe(target: Element): void {
        this.targets.add(target);
    }

    unobserve(target: Element): void {
        this.targets.delete(target);
    }

    disconnect(): void {
        this.targets.clear();
        ManualResizeObserver.all.delete(this);
    }

    static resized(target: Element, width: number, height: number): void {
        const entry = { target, borderBoxSize: [{ inlineSize: width, blockSize: height }] } as unknown as ResizeObserverEntry;

        for (const observer of ManualResizeObserver.all) {
            if (observer.targets.has(target)) {
                observer.callback([entry], observer as unknown as ResizeObserver);
            }
        }
    }
}
