import { UIProvider, isApplePlatform } from '@adecore/ui';
import i18next from 'i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DatabaseAction, DatabaseFiles, DatabaseNotice } from '../../actions.ts';
import type { DatabaseStorage } from '../../actions.ts';
import { createDatabaseClient } from '../../client/index.ts';
import type { DatabaseClient, DatabaseTransport } from '../../client/types.ts';
import { DatabaseProvider } from '../../DatabaseProvider.tsx';
import type { DatabaseMethod, DatabaseParams, DatabaseRequest, DatabaseResponse, DatabaseResult, StatementResult } from '../../protocol/index.ts';

/* A transport that remembers what it was asked and lets a test answer a method itself, which the fake database cannot for `execute`. */
export interface RecordedTransport {
    readonly transport: DatabaseTransport;
    readonly requests: DatabaseRequest[];
    of<M extends DatabaseMethod>(method: M): DatabaseRequest<M>[];
    executed(): string[];
    respond<M extends DatabaseMethod>(method: M, answer: ((params: DatabaseParams<M>) => DatabaseResult<M>) | null): void;
    /* Answers every `execute` with these results; by default the inner transport, which only reads. */
    onExecute(answer: ((sql: string) => readonly StatementResult[]) | null): void;
}

export function recordTransport(inner: DatabaseTransport): RecordedTransport {
    const requests: DatabaseRequest[] = [];
    const answers = new Map<DatabaseMethod, (params: never) => unknown>();

    const transport: DatabaseTransport = async (request): Promise<DatabaseResponse> => {
        requests.push(request);
        const answer = answers.get(request.method);

        if (answer !== undefined) {
            return { id: request.id, ok: true, result: answer(request.params as never) } as DatabaseResponse;
        }

        return inner(request);
    };

    const respond: RecordedTransport['respond'] = (method, answer) => {
        if (answer === null) {
            answers.delete(method);
        } else {
            answers.set(method, answer as (params: never) => unknown);
        }
    };

    return {
        transport,
        requests,
        of: <M extends DatabaseMethod>(method: M) => requests.filter((request) => request.method === method) as DatabaseRequest<M>[],
        executed: () => requests.flatMap((request) => (request.method === 'execute' ? [request.params.sql] : [])),
        respond,
        onExecute: (answer) => respond('execute', answer === null ? null : ({ sql }) => ({ results: [...answer(sql)], inTransaction: false }))
    };
}

export function done(sql: string, affected = 1): StatementResult {
    return { kind: 'done', sql, affected, lastInsertId: null, elapsedMs: 0 };
}

export interface MountOptions {
    /* Without it the view is mounted with no `DatabaseProvider`, as a grid of an app's own rows is. */
    readonly client?: DatabaseClient;
    readonly actions?: DatabaseAction[];
    /* Collects what the views hand the app as notices; without it they show their own. */
    readonly notices?: DatabaseNotice[];
    readonly storage?: DatabaseStorage;
    readonly files?: DatabaseFiles;
}

export interface Mounted {
    readonly container: HTMLElement;
    unmount(): Promise<void>;
    rerender(node: ReactNode): Promise<void>;
}

/* An i18next with no words of its own: `UIProvider` and `DatabaseProvider` add theirs. */
export async function createI18n() {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'en', fallbackLng: 'en', resources: {}, interpolation: { escapeValue: false } });

    return i18n;
}

export function clientOver(transport: DatabaseTransport): DatabaseClient {
    return createDatabaseClient(transport);
}

export function memoryStorage(): DatabaseStorage & { readonly entries: Map<string, string> } {
    const entries = new Map<string, string>();

    return {
        entries,
        get: (key) => entries.get(key) ?? null,
        set: (key, value) => {
            if (value === null) {
                entries.delete(key);
            } else {
                entries.set(key, value);
            }
        }
    };
}

/* Mounts a view the way an app does: inside `UIProvider` and `DatabaseProvider`, in a document that is part of the page so focus and portals behave. */
export async function mount(node: ReactNode, { client, actions, notices, storage, files }: MountOptions = {}): Promise<Mounted> {
    const i18n = await createI18n();
    const container = document.createElement('div');
    document.body.append(container);
    const root: Root = createRoot(container);

    const wrap = (inner: ReactNode): ReactNode => (
        <UIProvider i18n={i18n}>
            {client === undefined ? (
                inner
            ) : (
                <DatabaseProvider
                    client={client}
                    storage={storage}
                    files={files}
                    onAction={actions === undefined ? undefined : (action) => actions.push(action)}
                    onNotice={notices === undefined ? undefined : (notice) => notices.push(notice)}
                >
                    {inner}
                </DatabaseProvider>
            )}
        </UIProvider>
    );

    await act(async () => {
        root.render(wrap(node));
        await flush();
    });

    return {
        container,
        unmount: async () => {
            await perform(() => root.unmount());
            container.remove();
        },
        rerender: async (next) => {
            await perform(() => root.render(wrap(next)));
        }
    };
}

export async function settle(): Promise<void> {
    await act(flush);
}

/* Several turns of the event loop, since an answer from the transport takes a few promises and a timer before it lands in state. */
async function flush(): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
}

export function perform(change: () => void): Promise<void> {
    return act(async () => {
        change();
        await flush();
    });
}

export async function waitFor<T>(check: () => T, timeoutMs = 2000): Promise<T> {
    const started = Date.now();

    for (;;) {
        try {
            return check();
        } catch (error) {
            if (Date.now() - started > timeoutMs) {
                throw error;
            }

            await settle();
        }
    }
}

function everywhere(): HTMLElement {
    return document.body;
}

export function find(selector: string, within: ParentNode = everywhere()): HTMLElement {
    const found = [...within.querySelectorAll<HTMLElement>(selector)];

    if (found.length !== 1) {
        throw new Error(`Expected one element for "${selector}" and found ${found.length}.`);
    }

    return found[0]!;
}

export function findAll(selector: string, within: ParentNode = everywhere()): HTMLElement[] {
    return [...within.querySelectorAll<HTMLElement>(selector)];
}

function textOf(element: Element): string {
    return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function byText(selector: string, text: string | RegExp, within: ParentNode = everywhere()): HTMLElement {
    const matches = (element: Element): boolean => (typeof text === 'string' ? textOf(element) === text : text.test(textOf(element)));

    const found = findAll(selector, within).filter(matches);

    if (found.length !== 1) {
        throw new Error(`Expected one "${selector}" with text ${String(text)} and found ${found.length}: ${findAll(selector, within).map(textOf).join(' | ')}`);
    }

    return found[0]!;
}

export function byLabel(label: string, within: ParentNode = everywhere()): HTMLElement {
    return find(`[aria-label="${label}"]`, within);
}

export function focus(element: HTMLElement): Promise<void> {
    return perform(() => {
        element.focus();
    });
}

export function click(element: Element, init: MouseEventInit = {}): Promise<void> {
    return perform(() => {
        element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
    });
}

export function doubleClick(element: Element): Promise<void> {
    return perform(() => {
        element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    });
}

export function contextMenu(element: Element): Promise<void> {
    return perform(() => {
        element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 }));
    });
}

export function select(field: HTMLTextAreaElement | HTMLInputElement, start: number, end = start): Promise<void> {
    return perform(() => {
        field.focus();
        field.setSelectionRange(start, end);
    });
}

export const MOD: KeyboardEventInit = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };

export function press(element: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
    return perform(() => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
}

/* Sets the value of a text field the way typing does, so React sees an input event. */
export function type(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;

    return perform(() => {
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}
