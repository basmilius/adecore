# useCameraWheel

The wheel and the trackpad over a surface that pans and zooms, such as a canvas, a floor plan or a large diagram.

```tsx
import { useCameraWheel } from '@adecore/ui';
```

<Demo src="hooks/use-camera-wheel" />

- Two fingers pan, and so does a mouse wheel on its own.
- A pinch zooms around the pointer, and so does the wheel with Ctrl, or Cmd on a Mac.
- A notch of a mouse wheel is a step of 10 percent the zoom glides to. Quick notches add up.
- A trackpad moves the camera at most once per frame.
- The zoom settles on a whole percent, and on a tenth of a percent below 10%.

Every surface gets this without setting an option. You keep the camera and whatever you store, and tell the hook its limits and how to move it:

```tsx
const surface = useRef<HTMLDivElement>(null);

useCameraWheel(surface, {
    minZoom: 0.1,
    maxZoom: 4,
    zoom: () => store.getState().zoom,
    panBy: (dx, dy) => store.getState().panBy(dx, dy),
    zoomTo: (zoom, at) => store.getState().zoomTo(zoom, at)
});
```

`zoom` has to answer with what the last move left, so read it from a store or a ref. A value from the last render is a frame behind, and a glide then lands somewhere else.

The wheel stays between `minZoom` and `maxZoom`. Apply the zoom in `zoomTo` as you get it: a glide goes on until the camera is at its target. To stop the wheel from moving the camera, use `locks`. Clamp the zoom of your own buttons, such as [`ZoomControls`](/ui/layout/zoom-controls), yourself.

## Parameters

| Parameter | Type | |
| --- | --- | --- |
| `surface` | `RefObject<HTMLElement \| SVGElement \| null>` | The element that listens. It has to be there when the component mounts. Give it no border or padding, since `at` is measured from its outer edge; put those on a wrapper. |
| `camera` | `PanZoomCamera` | |
| `options` | `CameraWheelOptions` | |

It returns `flush`. Call it when a drag starts, so the drag begins where the camera is and not where it was a frame ago.

`PanZoomCamera` has:

| Member | Type | |
| --- | --- | --- |
| `minZoom`, `maxZoom` | `number` | The limits. `1` is 100%. |
| `zoom` | `() => number` | |
| `panBy` | `(dx: number, dy: number) => void` | In screen pixels. |
| `zoomTo` | `(zoom: number, at: SurfacePoint) => void` | `at` is a point of the surface in screen pixels, which stays where it is. |

## Options

| Option | Type | |
| --- | --- | --- |
| `locks` | `() => { pan: boolean; zoom: boolean }` | What the camera may not do now. The surface still takes the wheel, so nothing under it moves instead. |
| `defer` | `(event, zooming) => boolean` | `true` leaves the event to something on the surface, such as a list that scrolls. A pan that runs keeps the wheel and does not ask. |
| `onPan` | `(active: boolean) => void` | `true` on every event of a pan, `false` once the wheel is still for 160 ms, zooms, or the component unmounts. `false` can come without a pan before it. |

The hook takes the wheel in the capture phase and only over the surface. Ctrl with the wheel anywhere else still zooms the page.

## Without an element

`createCameraWheel(camera, options)` is the same wheel for events that arrive another way, such as messages from a page in a frame:

```tsx
const wheel = createCameraWheel<WheelInput>(camera);

wheel.wheel(message.wheel, () => message.at);
```

`wheel` returns `false` for a deferred event. `flush` applies the move that waits for its frame, and `dispose` stops everything.

`CameraWheel`, `CameraWheelOptions`, `PanZoomCamera`, `SurfacePoint` and `WheelInput` are exported types.
