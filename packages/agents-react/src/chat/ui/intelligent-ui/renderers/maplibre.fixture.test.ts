/*
 * MapLibre as the DOM tests of the map see it: a map and a marker that record what is asked of them.
 * Named as a test so the package does not ship it; it holds none.
 */
import { mock } from 'bun:test';

type Handler = (event?: unknown) => void;

export class FakeMap {
    static made: FakeMap[] = [];
    static fail = false;
    handlers = new Map<string, Handler[]>();
    fitted: Array<[unknown, Record<string, unknown>]> = [];
    styles: unknown[] = [];
    layout: Array<[string, string, unknown]> = [];
    removed = false;
    canvas = document.createElement('canvas');
    touchZoomRotate = { disableRotation: () => undefined };

    readonly options: Record<string, any>;

    constructor(options: Record<string, any>) {
        this.options = options;

        if (FakeMap.fail) {
            throw new Error('WebGL is not available');
        }

        FakeMap.made.push(this);
    }

    on(name: string, handler: Handler): void {
        this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler]);
    }

    emit(name: string, event: unknown = {}): void {
        for (const handler of this.handlers.get(name) ?? []) {
            handler(event);
        }
    }

    getCanvas() {
        return this.canvas;
    }

    getStyle() {
        return {
            layers: [
                { id: 'place', type: 'symbol', layout: { 'text-field': '{name}' } },
                { id: 'road', type: 'line', layout: {} },
                { id: 'icon', type: 'symbol', layout: {} }
            ]
        };
    }

    setLayoutProperty(layer: string, property: string, value: unknown): void {
        this.layout.push([layer, property, value]);
    }

    setStyle(style: unknown): void {
        this.styles.push(style);
    }

    fitBounds(bounds: unknown, options: Record<string, unknown>): void {
        this.fitted.push([bounds, options]);
    }

    // Twenty pixels to a degree, which puts places a degree apart one marker apart.
    project([lon, lat]: number[]): { x: number; y: number } {
        return { x: lon * this.scale, y: lat * this.scale };
    }

    scale = 20;

    off(name: string, handler: Handler): void {
        this.handlers.set(
            name,
            (this.handlers.get(name) ?? []).filter((known) => known !== handler)
        );
    }

    zoomIn = mock(() => undefined);
    zoomOut = mock(() => undefined);

    remove(): void {
        this.removed = true;
    }
}

export class FakeMarker {
    static made: FakeMarker[] = [];
    element: HTMLElement;
    lngLat: number[] = [];
    removed = false;

    constructor(options: { element: HTMLElement }) {
        this.element = options.element;
        FakeMarker.made.push(this);
    }

    offset: number[] = [0, 0];

    setLngLat(lngLat: number[]): this {
        this.lngLat = lngLat;

        return this;
    }

    setOffset(offset: number[]): this {
        this.offset = offset;

        return this;
    }

    addTo(): this {
        return this;
    }

    remove(): void {
        this.removed = true;
    }
}
