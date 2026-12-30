import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { useRef } from 'react';
import { setApplePlatform, type ApplePlatformSource } from '../platform.ts';
import { testPage } from '../render.fixture.test.tsx';
import { createCameraWheel, type CameraWheel, type CameraWheelOptions, type PanZoomCamera, type SurfacePoint, type WheelInput } from './camera-wheel.ts';
import { useCameraWheel } from './use-camera-wheel.ts';

const WHEEL: WheelInput = { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false };
const NOTCH_IN: WheelInput = { ...WHEEL, deltaY: -100, ctrlKey: true };
const NOTCH_OUT: WheelInput = { ...WHEEL, deltaY: 100, ctrlKey: true };
const POINTER: SurfacePoint = { x: 100, y: 50 };

interface FakeCamera extends PanZoomCamera {
    x: number;
    y: number;
    value: number;
    readonly pans: [number, number][];
    readonly zooms: [number, SurfacePoint][];
}

function fakeCamera(value = 1, keep: (zoom: number) => number = (zoom) => zoom): FakeCamera {
    return {
        x: 0,
        y: 0,
        value,
        pans: [],
        zooms: [],
        zoom() {
            return this.value;
        },
        panBy(dx, dy) {
            this.x += dx;
            this.y += dy;
            this.pans.push([dx, dy]);
        },
        zoomTo(zoom, at) {
            this.value = keep(zoom);
            this.zooms.push([zoom, at]);
        }
    };
}

const frames = new Map<number, FrameRequestCallback>();
let lastFrame = 0;
let restore: (() => void)[] = [];
let previousPlatform: ApplePlatformSource | null = null;
let wheels: CameraWheel<WheelInput>[] = [];

function frame(): void {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((callback) => callback(0));
}

function untilStill(): void {
    for (let i = 0; i < 100 && frames.size > 0; i++) {
        frame();
    }

    expect(frames.size).toBe(0);
    jest.advanceTimersByTime(200);
}

function wheelOf(camera: PanZoomCamera, options?: CameraWheelOptions<WheelInput>): (event: WheelInput) => boolean {
    const wheel = createCameraWheel(camera, options);
    wheels.push(wheel);

    return (event) => wheel.wheel(event, () => POINTER);
}

beforeEach(() => {
    jest.useFakeTimers();
    previousPlatform = setApplePlatform(() => false);

    const request = spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.set(++lastFrame, callback);

        return lastFrame;
    });

    const cancel = spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((handle) => {
        frames.delete(handle);
    });

    restore = [() => request.mockRestore(), () => cancel.mockRestore()];
});

afterEach(() => {
    wheels.forEach((wheel) => wheel.dispose());
    wheels = [];
    frames.clear();
    restore.forEach((run) => run());
    setApplePlatform(previousPlatform);
    jest.useRealTimers();
});

describe('a pan', () => {
    test('moves the camera once per frame by the sum of its events, without measuring the surface', () => {
        const camera = fakeCamera();
        const wheel = createCameraWheel<WheelInput>(camera);
        const at = jest.fn(() => POINTER);
        wheel.wheel({ ...WHEEL, deltaX: 12, deltaY: 24 }, at);
        wheel.wheel({ ...WHEEL, deltaX: 4, deltaY: -8 }, at);
        expect(camera.pans).toEqual([]);

        frame();
        expect(camera.pans).toEqual([[-16, -16]]);
        expect(at).not.toHaveBeenCalled();
        wheel.dispose();
    });

    test('is what a mouse wheel without the modifier does', () => {
        const camera = fakeCamera();
        wheelOf(camera)({ ...NOTCH_IN, ctrlKey: false });
        untilStill();

        expect([camera.y, camera.value]).toEqual([100, 1]);
    });

    test('keeps the wheel over something that would take it, until the wheel is still', () => {
        let over = false;
        const active: boolean[] = [];
        const send = wheelOf(fakeCamera(), { defer: (_, zooming) => over && !zooming, onPan: (panning) => active.push(panning) });
        const step = { ...WHEEL, deltaY: 10 };

        expect(send(step)).toBe(true);
        over = true;
        jest.advanceTimersByTime(100);
        expect(send(step)).toBe(true);
        jest.advanceTimersByTime(100);
        expect(send(step)).toBe(true);
        expect(active).toEqual([true]);

        jest.advanceTimersByTime(200);
        expect(active).toEqual([true, false]);
        expect(send(step)).toBe(false);
        expect(send({ ...step, ctrlKey: true })).toBe(true);
    });
});

describe('a pinch', () => {
    test('zooms once per frame around the last point and settles on a whole percent', () => {
        const camera = fakeCamera();
        const send = wheelOf(camera);
        send({ ...WHEEL, deltaY: -5, ctrlKey: true });
        send({ ...WHEEL, deltaY: -15, ctrlKey: true });
        frame();

        expect(camera.zooms).toHaveLength(1);
        expect(camera.zooms[0]![0]).toBeCloseTo(Math.exp(0.2));
        expect(camera.zooms[0]![1]).toEqual(POINTER);

        untilStill();
        expect(camera.value).toBe(1.22);
    });

    test('cannot jump on one coarse event', () => {
        const camera = fakeCamera();
        wheelOf(camera)({ ...WHEEL, deltaY: 39, ctrlKey: true });
        frame();

        expect(camera.value).toBeCloseTo(Math.exp(-0.25));
    });

    test('is applied before a pan or a notch that follows it in the same frame', () => {
        const camera = fakeCamera();
        const send = wheelOf(camera);
        send({ ...WHEEL, deltaY: -10, ctrlKey: true });
        send({ ...WHEEL, deltaX: 5 });
        expect(camera.zooms).toHaveLength(1);

        send({ ...WHEEL, deltaY: -10, ctrlKey: true });
        expect(camera.pans).toEqual([[-5, 0]]);
        send(NOTCH_IN);
        expect(camera.zooms).toHaveLength(2);
    });

    test('does not settle a zoom that something else chose since', () => {
        const camera = fakeCamera();
        wheelOf(camera)({ ...WHEEL, deltaY: -10, ctrlKey: true });
        frame();
        camera.value = 0.734;
        untilStill();

        expect(camera.value).toBe(0.734);
    });
});

describe('a notch with the modifier', () => {
    test('glides to a step of ten percent, and as many steps back end where they began', () => {
        const camera = fakeCamera();
        const send = wheelOf(camera);
        send(NOTCH_IN);
        frame();
        expect(camera.value).toBeGreaterThan(1);
        expect(camera.value).toBeLessThan(1.05);

        untilStill();
        expect(camera.value).toBe(1.1);
        expect(camera.zooms.length).toBeGreaterThan(5);

        send(NOTCH_IN);
        untilStill();
        expect(camera.value).toBe(1.21);

        send(NOTCH_OUT);
        untilStill();
        send(NOTCH_OUT);
        untilStill();
        expect(camera.value).toBe(1);
    });

    test('adds to a glide that runs, also when one event holds more notches', () => {
        const camera = fakeCamera();
        const send = wheelOf(camera);
        send(NOTCH_IN);
        frame();
        send({ ...NOTCH_IN, deltaY: -200 });
        untilStill();

        expect(camera.value).toBe(1.33);
    });

    test('counts in lines too', () => {
        const camera = fakeCamera();
        wheelOf(camera)({ ...NOTCH_OUT, deltaY: 3, deltaMode: 1 });
        untilStill();

        expect(camera.value).toBe(0.91);
    });

    test.each([0.03, 0.04, 0.05, 0.1])('moves both ways from %p', (start) => {
        const closer = fakeCamera(start);
        wheelOf(closer)(NOTCH_IN);
        untilStill();
        expect(closer.value).toBeGreaterThan(start);

        const further = fakeCamera(start);
        wheelOf(further)(NOTCH_OUT);
        untilStill();
        expect(further.value).toBeLessThan(start);
    });

    test('stops at the limit of the camera and leaves it at the next notch back', () => {
        const camera = fakeCamera(3.9, (zoom) => Math.min(4, zoom));
        const send = wheelOf(camera);

        for (let i = 0; i < 5; i++) {
            send(NOTCH_IN);
        }

        untilStill();
        expect(camera.value).toBe(4);

        send(NOTCH_OUT);
        untilStill();
        expect(camera.value).toBe(3.64);
    });

    test('ends with a camera that refuses to zoom', () => {
        const camera = fakeCamera(1, () => 1);
        wheelOf(camera)(NOTCH_IN);
        untilStill();

        expect(camera.value).toBe(1);
    });

    test('arrives with a camera that rounds every zoom it gets', () => {
        const camera = fakeCamera(1, (zoom) => Math.round(zoom * 100) / 100);
        wheelOf(camera)(NOTCH_IN);
        untilStill();

        expect(camera.value).toBe(1.1);
    });

    test('gives way to a zoom that something else chose, and starts from there at the next notch', () => {
        const camera = fakeCamera();
        const send = wheelOf(camera);
        send(NOTCH_IN);
        frame();
        camera.value = 2;
        untilStill();
        expect(camera.value).toBe(2);

        send(NOTCH_IN);
        frame();
        camera.value = 0.5;
        send(NOTCH_IN);
        untilStill();
        expect(camera.value).toBe(0.55);
    });

    test('is one step with Cmd on macOS however little a slow one travels, where two fingers on a trackpad still zoom freely', () => {
        setApplePlatform(() => true);
        const mouse = fakeCamera();
        wheelOf(mouse)({ ...WHEEL, deltaY: -4, wheelDeltaY: 120, metaKey: true });
        untilStill();
        expect(mouse.value).toBe(1.1);

        const trackpad = fakeCamera();
        wheelOf(trackpad)({ ...WHEEL, deltaY: -4, wheelDeltaY: 12, metaKey: true });
        frame();
        expect(trackpad.value).toBeCloseTo(Math.exp(0.04));
    });

    test('is not what a trackpad pinch on macOS is, though Chromium gives each of its events the units of a whole notch', () => {
        setApplePlatform(() => true);
        const camera = fakeCamera();
        const send = wheelOf(camera);
        const pinch = { ...WHEEL, deltaY: -2.4693, wheelDeltaY: 120, ctrlKey: true };
        send(pinch);
        send(pinch);
        frame();

        expect(camera.zooms).toHaveLength(1);
        expect(camera.value).toBeCloseTo(Math.exp(2 * 0.024693));
    });

    test('reads the wheel units on macOS only, where a touchpad elsewhere reports more of them', () => {
        const camera = fakeCamera();
        wheelOf(camera)({ ...WHEEL, deltaY: -4, wheelDeltaY: 120, ctrlKey: true });
        frame();

        expect(camera.value).toBeCloseTo(Math.exp(0.04));
    });
});

test('the Windows key does not zoom', () => {
    const camera = fakeCamera();
    wheelOf(camera)({ ...NOTCH_IN, ctrlKey: false, metaKey: true });
    untilStill();

    expect(camera.zooms).toEqual([]);
});

test('disposing applies what waits, ends the pan and leaves nothing running', () => {
    const camera = fakeCamera();
    const active: boolean[] = [];
    const wheel = createCameraWheel<WheelInput>(camera, { onPan: (panning) => active.push(panning) });
    wheel.wheel(NOTCH_IN, () => POINTER);
    wheel.wheel({ ...WHEEL, deltaX: 5 }, () => POINTER);
    wheel.dispose();

    expect(camera.x).toBe(-5);
    expect(active).toEqual([true, false]);
    expect(frames.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
});

describe('the hook', () => {
    const { container, render, unmount } = testPage();
    function Surface({ camera, taken = false }: { camera: PanZoomCamera; taken?: boolean }) {
        const surface = useRef<HTMLDivElement>(null);
        const flush = useCameraWheel(surface, camera, { defer: () => taken });

        return (
            <>
                <div ref={surface} data-surface>
                    <button type="button" onClick={() => flush()}>
                        card
                    </button>
                </div>
                <p>outside</p>
            </>
        );
    }

    const send = (selector: string, init: WheelEventInit): WheelEvent => {
        // The test page's wheel event knows its deltas only, not the pointer and the modifiers.
        const event = Object.assign(new WheelEvent('wheel', { bubbles: true, cancelable: true }), init);
        container.querySelector(selector)!.dispatchEvent(event);

        return event;
    };

    test('takes the wheel anywhere on the surface and zooms around the pointer in it', async () => {
        const camera = fakeCamera();
        const outer = jest.fn();
        const inner = jest.fn();
        container.addEventListener('wheel', outer);
        await render(<Surface camera={camera} />);
        container.querySelector('button')!.addEventListener('wheel', inner);
        const surface = container.querySelector('[data-surface]')!;
        spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 30, top: 20 } as DOMRect);

        expect(send('button', { deltaY: -10, ctrlKey: true, clientX: 130, clientY: 70 }).defaultPrevented).toBe(true);
        frame();
        expect(camera.zooms[0]![1]).toEqual({ x: 100, y: 50 });
        expect(inner).not.toHaveBeenCalled();
        expect(outer).not.toHaveBeenCalled();

        expect(send('p', { deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(false);
        expect(outer).toHaveBeenCalledTimes(1);
        container.removeEventListener('wheel', outer);
    });

    test('follows the camera and the options of the last render, and leaves a deferred event alone', async () => {
        const first = fakeCamera();
        const second = fakeCamera();
        await render(<Surface camera={first} />);
        await render(<Surface camera={second} />);
        send('button', { deltaX: 10 });
        container.querySelector('button')!.click();
        expect([first.x, second.x]).toEqual([0, -10]);

        jest.advanceTimersByTime(200);
        await render(<Surface camera={second} taken />);
        expect(send('button', { deltaX: 10 }).defaultPrevented).toBe(false);
    });

    test('lets go of the surface when it unmounts', async () => {
        const camera = fakeCamera();
        await render(<Surface camera={camera} />);
        const surface = container.querySelector('[data-surface]')!;
        await unmount();
        surface.dispatchEvent(new WheelEvent('wheel', { deltaX: 10 }));

        expect(frames.size).toBe(0);
    });
});
