import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EMPTY_DRAFT, useUnstoredPart, writeDraft, type ChatDraft } from './drafts';

const QUOTA = 1000;
const ownStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
const element = document.createElement('div');
let root: Root;

function Parts() {
    return <>{[useUnstoredPart('full'), useUnstoredPart('typed')].map((part) => part ?? 'kept').join(' ')}</>;
}

const typed = (text: string): ChatDraft => ({ ...EMPTY_DRAFT, text });
const withFile = (size: number): ChatDraft => ({ ...EMPTY_DRAFT, attachments: [{ name: 'a.txt', mime: 'text/plain', data: 'a'.repeat(size) }] });

beforeEach(async () => {
    const items = new Map<string, string>();

    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => {
                if (value.length > QUOTA) {
                    throw new Error('QuotaExceededError');
                }

                items.set(key, value);
            }
        }
    });

    root = createRoot(element);
    await act(async () => root.render(<Parts />));
});

afterEach(async () => {
    await act(async () => root.unmount());
    writeDraft('full', EMPTY_DRAFT);
    writeDraft('typed', EMPTY_DRAFT);
    Object.defineProperty(globalThis, 'localStorage', ownStorage);
});

test('a draft storage refuses whole says so until a write takes it along', async () => {
    await act(async () => writeDraft('full', withFile(700)));
    expect(element.textContent).toBe('kept kept');

    await act(async () => writeDraft('typed', typed('x'.repeat(300))));
    expect(element.textContent).toBe('kept draft');

    // The files of the other chat went, and with them what stood in the way of this text.
    await act(async () => writeDraft('full', EMPTY_DRAFT));
    expect(element.textContent).toBe('kept kept');
});

test('a draft kept without its files names only the files', async () => {
    await act(async () => writeDraft('full', withFile(QUOTA)));
    expect(element.textContent).toBe('files kept');
});
