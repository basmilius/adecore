import { serveEditorSearch, type EditorSearchInput, type EditorSearchOutput } from './search-worker.ts';
import type { Editor, EditorFindQuery, EditorFindState } from './types.ts';

export function searchWorker() {
    const events = new EventTarget();
    let receive: ((event: MessageEvent<EditorSearchInput>) => void) | undefined;
    let stopped = false;

    const dispose = serveEditorSearch({
        addEventListener(_type, listener) {
            receive = listener;
        },
        removeEventListener() {
            receive = undefined;
        },
        postMessage(data: EditorSearchOutput) {
            queueMicrotask(() => {
                if (!stopped) {
                    events.dispatchEvent(Object.assign(new Event('message'), { data }));
                }
            });
        }
    });

    return {
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        postMessage(data: EditorSearchInput) {
            queueMicrotask(() => {
                if (!stopped) {
                    receive?.({ data } as MessageEvent<EditorSearchInput>);
                }
            });
        },
        terminate() {
            stopped = true;
            dispose();
        }
    };
}

export function findAsync(editor: Editor, query: EditorFindQuery): Promise<EditorFindState> {
    return new Promise((resolve) => {
        const off = editor.onFind((state) => {
            if (!state.searching) {
                off();
                resolve(state);
            }
        });

        editor.find(query);
    });
}

export function findEvent(editor: Editor, ready: (state: EditorFindState) => boolean): Promise<EditorFindState> {
    return new Promise((resolve) => {
        const off = editor.onFind((state) => {
            queueMicrotask(() => {
                if (ready(state)) {
                    off();
                    resolve(state);
                }
            });
        });
    });
}
