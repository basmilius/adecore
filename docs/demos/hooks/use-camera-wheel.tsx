import { useCameraWheel, ZoomControls, type PanZoomCamera } from '@adecore/ui';
import { useRef, useState, useSyncExternalStore } from 'react';

const LIMITS = { minZoom: 0.1, maxZoom: 4 };
const START = { x: 24, y: 24, zoom: 1 };
const NAMES = ['Intake', 'Sketch', 'Review', 'Build', 'Test', 'Release', 'Measure', 'Archive'];
const NOTES = Array.from({ length: 12 }, (_, i) => `Note ${i + 1}`);

/* Kept outside React, so the wheel reads what its last move left without waiting for a render. */
function createCamera() {
    let view = START;
    const listeners = new Set<() => void>();

    const set = (next: typeof START): void => {
        view = next;
        listeners.forEach((listener) => listener());
    };

    return {
        ...LIMITS,
        subscribe(listener: () => void) {
            listeners.add(listener);

            return () => {
                listeners.delete(listener);
            };
        },
        view: () => view,
        reset: () => set(START),
        zoom: () => view.zoom,
        panBy: (dx, dy) => set({ ...view, x: view.x + dx, y: view.y + dy }),
        zoomTo(wanted, at) {
            const zoom = Math.min(LIMITS.maxZoom, Math.max(LIMITS.minZoom, wanted));
            const ratio = zoom / view.zoom;
            set({ zoom, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio });
        }
    } satisfies PanZoomCamera & Record<string, unknown>;
}

export default function UseCameraWheelDemo() {
    const surface = useRef<HTMLDivElement>(null);
    const [camera] = useState(createCamera);
    const { x, y, zoom } = useSyncExternalStore(camera.subscribe, camera.view, camera.view);

    useCameraWheel(surface, camera, {
        defer: (event, zooming) => !zooming && (event.target as Element).closest('[data-scrolls]') !== null
    });

    const zoomInMiddle = (next: number): void => {
        const { clientWidth, clientHeight } = surface.current!;
        camera.zoomTo(next, { x: clientWidth / 2, y: clientHeight / 2 });
    };

    return (
        <div className="relative w-full">
            <div ref={surface} className="h-80 overflow-hidden rounded-lg border border-border bg-bg">
                <div className="flex w-160 origin-top-left gap-4" style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})` }}>
                    <div className="grid grow grid-cols-3 gap-4">
                        {NAMES.map((name) => (
                            <div key={name} className="h-20 rounded-lg border border-border bg-surface p-3 text-xs text-text">
                                {name}
                            </div>
                        ))}
                    </div>
                    <div data-scrolls className="h-44 w-36 shrink-0 overflow-y-auto rounded-lg border border-border bg-surface p-3 text-xs text-text-muted">
                        <p className="text-text">Scrolls by itself</p>
                        {NOTES.map((note) => (
                            <p key={note} className="mt-2">
                                {note}
                            </p>
                        ))}
                    </div>
                </div>
            </div>
            <div className="absolute right-3 bottom-3 rounded-lg border border-border bg-surface p-1">
                <ZoomControls size="sm" zoom={zoom} onZoomChange={zoomInMiddle} onFitAll={camera.reset} />
            </div>
        </div>
    );
}
