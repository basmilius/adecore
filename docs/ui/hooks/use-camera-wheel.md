# useCameraWheel

The wheel and the trackpad over a surface that pans and zooms, such as a canvas, a floor plan or a large diagram.

```tsx
import { useCameraWheel } from '@adecore/ui';
```

<Demo src="hooks/use-camera-wheel" />

- Two fingers pan, and so does a mouse wheel on its own.
- A pinch zooms around the pointer, and so does the wheel with Ctrl, or Cmd on a Mac.
- A notch of a mouse wheel is a step of 10 percent the zoom glides to. Quick notches add up.
- On a Mac a slow notch travels only a few pixels. With Cmd it is still a whole step. With Ctrl it zooms a little, like a pinch, because the browser reports the two alike.
- A trackpad moves the camera at most once per frame.
- The zoom settles on a whole percent, and on a tenth of a percent below 10%.

You keep the camera, with its limits and whatever you store. The hook asks for three functions:

```tsx
const surface = useRef<HTMLDivElement>(null);

useCameraWheel(surface, {
    zoom: () => store.getState().zoom,
    panBy: (dx, dy) => store.getState().panBy(dx, dy),
    zoomTo: (zoom, at) => store.getState().zoomTo(zoom, at)
});
```

`zoom` has to answer with what the last move left, so read it from a store or a ref. A value from the last render is a frame behind, and a glide then stops after its first step.

Clamp in `zoomTo`. A glide ends at your limit, and also when something else changes the zoom, such as a button of [`ZoomControls`](/ui/layout/zoom-controls). To lock the camera, ignore `panBy` or `zoomTo`.

## Parameters

| Parameter | Type | |
| --- | --- | --- |
| `surface` | `RefObject<HTMLElement \| SVGElement \| null>` | The element that listens. It has to be there when the component mounts. |
| `camera` | `PanZoomCamera` | |
| `options` | `CameraWheelOptions` | |

It returns `flush`. Call it when a drag starts, so the drag begins where the camera is and not where it was a frame ago.

`PanZoomCamera` has:

| Member | Type | |
| --- | --- | --- |
| `zoom` | `() => number` | `1` is 100%. |
| `panBy` | `(dx: number, dy: number) => void` | In screen pixels. |
| `zoomTo` | `(zoom: number, at: SurfacePoint) => void` | `at` is a point of the surface in screen pixels, which stays where it is. |

## Options

| Option | Type | |
| --- | --- | --- |
| `defer` | `(event, zooming) => boolean` | `true` leaves the event to something on the surface, such as a list that scrolls. A pan that runs keeps the wheel and does not ask. |
| `onPan` | `(active: boolean) => void` | `true` when a pan starts, `false` once the wheel is still for 160 ms or zooms. |

The hook takes the wheel in the capture phase and only over the surface. Ctrl with the wheel anywhere else still zooms the page.

## Without an element

`createCameraWheel(camera, options)` is the same wheel for events that arrive another way, such as messages from a page in a frame:

```tsx
const wheel = createCameraWheel<WheelInput>(camera);

wheel.wheel(message.wheel, () => message.at);
```

`wheel` returns `false` for a deferred event. `flush` applies the move that waits for its frame, and `dispose` stops everything. Pass `wheelDeltaY` along as well: with Cmd on a Mac it tells a slow notch of a mouse wheel from a trackpad.

`CameraWheel`, `CameraWheelOptions`, `PanZoomCamera`, `SurfacePoint` and `WheelInput` are exported types.
