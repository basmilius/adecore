import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { createCameraWheel, type CameraWheel, type CameraWheelOptions, type PanZoomCamera } from './camera-wheel.ts';

const UNLOCKED = { pan: false, zoom: false };

/*
 * Lets the wheel over `surface` move `camera`. Returns `flush`, for a drag that starts while a move waits for
 * its frame. The surface has to be on the page when the component mounts.
 */
export function useCameraWheel(surface: RefObject<HTMLElement | SVGElement | null>, camera: PanZoomCamera, options: CameraWheelOptions = {}): () => void {
    const latest = useRef({ camera, options });
    const current = useRef<CameraWheel | null>(null);

    useLayoutEffect(() => {
        latest.current = { camera, options };
    });

    useEffect(() => {
        // Either kind has the same wheel events, but TypeScript cannot call `addEventListener` on the union.
        const element = surface.current as HTMLElement | null;

        if (element === null) {
            return;
        }

        const wheel = createCameraWheel(
            {
                get minZoom() {
                    return latest.current.camera.minZoom;
                },
                get maxZoom() {
                    return latest.current.camera.maxZoom;
                },
                zoom: () => latest.current.camera.zoom(),
                panBy: (dx, dy) => latest.current.camera.panBy(dx, dy),
                zoomTo: (zoom, at) => latest.current.camera.zoomTo(zoom, at)
            },
            {
                locks: () => latest.current.options.locks?.() ?? UNLOCKED,
                defer: (event, zooming) => latest.current.options.defer?.(event, zooming) === true,
                onPan: (active) => latest.current.options.onPan?.(active)
            }
        );

        const onWheel = (event: WheelEvent): void => {
            const at = () => {
                const { left, top } = element.getBoundingClientRect();

                return { x: event.clientX - left, y: event.clientY - top };
            };

            if (wheel.wheel(event, at)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };

        // React listens passively, which cannot stop the page from zooming. Capturing keeps a scroller on the surface from moving along.
        const listener = { passive: false, capture: true };
        current.current = wheel;
        element.addEventListener('wheel', onWheel, listener);

        return () => {
            element.removeEventListener('wheel', onWheel, listener);
            wheel.dispose();
            current.current = null;
        };
    }, [surface]);

    return () => current.current?.flush();
}
