import type { BackendEvent } from '../backends/backend.ts';
import { errorText } from '../error-text.ts';

/* The input of a tool call as far as the model has written it. */
export interface StreamedToolInput {
    readonly toolUseId: string;
    // As the CLI calls it, so a tool of an MCP server is `mcp__<server>__<tool>`.
    readonly toolName: string;
    // The raw JSON text from its first character on, empty at the start; `readPartialJsonStrings` reads a field out of it.
    readonly json: string;
    // `complete` and `broken` are each the last word on a call. A `broken` one never ran: the turn, the message or the
    // process ended before its input was whole.
    readonly state: 'writing' | 'complete' | 'broken';
}

export type ToolInputListener = (input: StreamedToolInput) => void;

export type ToolInputEvent = Extract<BackendEvent, { type: 'input.started' | 'input.delta' | 'input.ended' }>;

interface OpenInput {
    readonly toolName: string;
    readonly listener: ToolInputListener;
    json: string;
}

export function isToolInputEvent(event: BackendEvent): event is ToolInputEvent {
    return event.type === 'input.started' || event.type === 'input.delta' || event.type === 'input.ended';
}

/* A call without arguments may write nothing at all, which the CLI takes as an empty object. */
function isWhole(json: string): boolean {
    if (json === '') {
        return true;
    }

    try {
        JSON.parse(json);

        return true;
    } catch {
        return false;
    }
}

/* Collects the inputs the host wants to follow while the model writes them; it keeps nothing of any other call. */
export class ToolInputStreams {
    private readonly open = new Map<string, OpenInput>();
    private readonly listenerFor: (toolName: string) => ToolInputListener | undefined;

    constructor(listenerFor: (toolName: string) => ToolInputListener | undefined) {
        this.listenerFor = listenerFor;
    }

    receive(event: ToolInputEvent): void {
        if (event.type === 'input.started') {
            this.start(event.ref, event.name);

            return;
        }

        const input = this.open.get(event.ref);

        if (input === undefined) {
            return;
        }

        if (event.type === 'input.delta') {
            input.json += event.text;
            this.tell(event.ref, input, 'writing');

            return;
        }

        this.open.delete(event.ref);
        // A reply cut off at its token limit closes the block over half an object.
        this.tell(event.ref, input, event.complete && isWhole(input.json) ? 'complete' : 'broken');
    }

    /* Ends every input still being written, for a turn or a process that is over. */
    breakOff(): void {
        const broken = [...this.open];
        this.open.clear();

        for (const [ref, input] of broken) {
            this.tell(ref, input, 'broken');
        }
    }

    private start(ref: string, toolName: string): void {
        let listener: ToolInputListener | undefined;

        try {
            listener = this.listenerFor(toolName);
        } catch (error) {
            console.error('Asking whether to stream a tool input failed:', errorText(error));
        }

        if (listener !== undefined) {
            const input = { toolName, listener, json: '' };
            this.open.set(ref, input);
            this.tell(ref, input, 'writing');
        }
    }

    // A throw would reach the backend, which takes it for a broken connection and fails the turn.
    private tell(ref: string, input: OpenInput, state: StreamedToolInput['state']): void {
        try {
            input.listener({ toolUseId: ref, toolName: input.toolName, json: input.json, state });
        } catch (error) {
            console.error('Following a tool input failed:', errorText(error));
        }
    }
}
