/* The room a page keeps free at the start of its first column for the window's own controls, such as the traffic lights. */
export interface WindowControlsState {
    /* In CSS pixels from the window's left edge; `null` where the window draws no controls there, or hides them, as in fullscreen. */
    inset: number | null;
}

export interface WindowControlsOptions {
    fullscreen?: boolean;

    /* Where macOS puts the traffic lights, as `trafficLights` of `createTheme` sets them. */
    trafficLights?: { x: number; y: number };

    /* How far a column at the window's left edge, such as a rail, pushes the traffic lights to the right. */
    offset?: number;
}

export const TRAFFIC_LIGHTS = { x: 17, y: 17 };

/* Three lights of 12 pixels with 8 between them. */
const TRAFFIC_LIGHTS_WIDTH = 52;

/* Where the traffic lights go once a column of `offset` pixels stands before them. */
export function trafficLightsAt(offset = 0, lights = TRAFFIC_LIGHTS): { x: number; y: number } {
    return { x: lights.x + offset, y: lights.y };
}

/*
 * The room for the controls on a platform. A page reads it from its own platform before the shell answers,
 * so its first frame already clears the traffic lights instead of moving once the answer comes in.
 */
export function windowControlsOf(platform: string, options: WindowControlsOptions = {}): WindowControlsState {
    const lights = options.trafficLights ?? TRAFFIC_LIGHTS;

    if (platform !== 'darwin' || options.fullscreen) {
        return { inset: null };
    }

    // As far past the lights as they sit from the column before them, so they read as a group of their own.
    return { inset: (options.offset ?? 0) + lights.x * 2 + TRAFFIC_LIGHTS_WIDTH };
}
