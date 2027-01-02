import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { syncAnimations, takeAnimation } from './synced-animations.ts';

const STEP_MS = 1000 / 15;

class FakeAnimation {
    readonly animationName: string | undefined;
    currentTime: number | null = 0;
    paused = false;
    sets = 0;

    constructor(animationName?: string) {
        this.animationName = animationName;

        if (animationName === undefined) {
            Reflect.deleteProperty(this, 'animationName');
        }

        let time: number | null = 0;

        Object.defineProperty(this, 'currentTime', {
            get: () => time,
            set: (next: number | null) => {
                time = next;
                this.sets++;
            }
        });
    }

    pause(): void {
        this.paused = true;
    }
}

function elementWith(...animations: FakeAnimation[]) {
    return { isConnected: true, getAnimations: () => animations };
}

function start(animationName: string, element: ReturnType<typeof elementWith>): void {
    takeAnimation({ animationName, target: element as unknown as EventTarget });
}

describe('a looping animation on the shared clock', () => {
    const elements: ReturnType<typeof elementWith>[] = [];
    let now = 0;
    let clock: ReturnType<typeof jest.spyOn>;

    const mount = (...animations: FakeAnimation[]) => {
        const element = elementWith(...animations);
        elements.push(element);

        return element;
    };

    const advance = (ms: number): void => {
        for (let passed = 0; passed < ms; passed++) {
            now++;
            jest.advanceTimersByTime(1);
        }
    };

    beforeEach(() => {
        jest.useFakeTimers();
        now = 1000;
        clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
    });

    afterEach(() => {
        for (const element of elements.splice(0)) {
            element.isConnected = false;
        }

        advance(STEP_MS + 1);
        clock.mockRestore();
        jest.useRealTimers();
    });

    test('moves two spinners together, whenever they mounted', () => {
        const early = new FakeAnimation('spinner-turn');
        const late = new FakeAnimation('spinner-turn');

        start('spinner-turn', mount(early));
        advance(500);
        start('spinner-turn', mount(late));
        advance(STEP_MS + 1);

        expect([early.paused, late.paused]).toEqual([true, true]);
        expect(early.currentTime).toBeGreaterThan(1500);
        expect(late.currentTime).toBe(early.currentTime);
    });

    test('moves an animation once per step and not once per frame', () => {
        const turn = new FakeAnimation('spinner-turn');

        start('spinner-turn', mount(turn));
        const before = turn.sets;

        advance(1000);

        expect(turn.sets - before).toBeGreaterThanOrEqual(14);
        expect(turn.sets - before).toBeLessThanOrEqual(16);
    });

    test('leaves an unlisted animation and a script animation on the same element alone', () => {
        const fade = new FakeAnimation('chat-fade');
        const scripted = new FakeAnimation();
        const turn = new FakeAnimation('spinner-turn');
        const element = mount(fade, scripted, turn);

        start('chat-fade', element);
        start('spinner-turn', element);

        expect([fade.paused, scripted.paused, turn.paused]).toEqual([false, false, true]);
    });

    test('takes an app animation once it is added by name', () => {
        const pulse = new FakeAnimation('app-pulse');
        const element = mount(pulse);

        start('app-pulse', element);
        expect(pulse.paused).toBe(false);

        syncAnimations(['app-pulse']);
        start('app-pulse', element);
        expect(pulse.paused).toBe(true);
    });

    test('lets go of an animation its styles ended and of one whose element left the page, and then rests', () => {
        const ended = new FakeAnimation('spinner-turn');
        const removed = new FakeAnimation('spinner-turn');
        const element = mount(removed);

        start('spinner-turn', mount(ended));
        start('spinner-turn', element);
        ended.currentTime = null;
        element.isConnected = false;
        const sets = removed.sets;
        advance(STEP_MS * 3);

        expect(ended.currentTime).toBeNull();
        expect(removed.sets).toBe(sets);
        expect(jest.getTimerCount()).toBe(0);
    });
});
