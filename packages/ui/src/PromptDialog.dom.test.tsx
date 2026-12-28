import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { PromptDialog, type PromptDialogProps } from './PromptDialog.tsx';

describe('a prompt dialog that asks several questions', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(async () => {
        const { createRoot } = await import('react-dom/client');
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
    });

    const ask = async (props: Partial<PromptDialogProps>): Promise<void> => {
        await act(async () => root.render(<PromptDialog open title="Rename" confirmLabel="Confirm" onConfirm={() => {}} onOpenChange={() => {}} {...props} />));
    };

    const confirm = (): HTMLButtonElement => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Confirm')!;

    test('keeps a step that is still running, and its failure, out of the next question', async () => {
        const first = Promise.withResolvers<void>();
        await ask({ title: 'Rename A', onConfirm: () => first.promise });
        await act(async () => confirm().click());
        expect(confirm().disabled).toBe(true);

        await ask({ title: 'Rename A', open: false });
        const second = Promise.withResolvers<void>();
        await ask({ title: 'Delete B', onConfirm: () => second.promise });
        expect(confirm().disabled).toBe(false);
        await act(async () => confirm().click());

        await act(async () => first.reject(new Error('A failed')));
        expect(document.querySelector('[role="alert"]')).toBeNull();
        expect(confirm().disabled).toBe(true);

        await act(async () => second.reject(new Error('B failed')));
        expect(document.querySelector('[role="alert"]')?.textContent).toBe('B failed');
        expect(confirm().disabled).toBe(false);
    });

    test('starts a question that follows another without closing on empty fields', async () => {
        await ask({ title: 'Name of the folder', field: { label: 'Name' } });
        const input = document.querySelector('input')!;

        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Drafts');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });

        expect(input.value).toBe('Drafts');
        await ask({ title: 'Name of the file', field: { label: 'Name' } });
        expect(document.querySelector('input')!.value).toBe('');
    });
});
