import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import * as Table from './index.parts.ts';
import type { TableColumnLayout } from './parts.tsx';

const COLUMNS: TableColumnLayout[] = [{ width: 'minmax(0,2fr)' }, { width: 'auto', align: 'end', hideBelow: 'md' }, { width: '120px', hideBelow: 'sm' }];

describe('a table row under the pointer and the keyboard', () => {
    let container: HTMLDivElement;
    let clicks: number;
    let root: Root;

    const mount = async (node: ReactNode): Promise<HTMLElement> => {
        const { createRoot } = await import('react-dom/client');
        root = createRoot(container);
        await act(async () => root.render(node));

        return container.querySelector<HTMLElement>('[role="row"]')!;
    };

    const clickable = (
        <Table.Root label="Projects" columns={COLUMNS}>
            <Table.Row onClick={() => clicks++}>
                <Table.Cell>Site</Table.Cell>
                <Table.Cell>
                    <button type="button">Remove</button>
                </Table.Cell>
            </Table.Row>
        </Table.Root>
    );

    const press = async (target: HTMLElement, key: string): Promise<void> => {
        await act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    };

    beforeEach(() => {
        clicks = 0;
        container = document.createElement('div');
        document.body.append(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
    });

    test('is a tab stop that a click, Enter and Space activate', async () => {
        const row = await mount(clickable);
        expect(row.tabIndex).toBe(0);
        await act(async () => row.click());
        await press(row, 'Enter');
        await press(row, ' ');
        await press(row, 'a');
        expect(clicks).toBe(3);
    });

    test('leaves a click and a key on a control inside it to the control', async () => {
        const row = await mount(clickable);
        const button = row.querySelector('button')!;
        await act(async () => button.click());
        await press(button, 'Enter');
        expect(clicks).toBe(0);
    });

    test('keeps its click but leaves the tab order to its own control when not focusable', async () => {
        const row = await mount(
            <Table.Root label="Projects" columns={COLUMNS}>
                <Table.Row focusable={false} onClick={() => clicks++}>
                    <Table.Cell>
                        <input type="checkbox" aria-label="Pick Site" />
                    </Table.Cell>
                    <Table.Cell>Site</Table.Cell>
                </Table.Row>
            </Table.Root>
        );

        await act(async () => row.querySelector<HTMLElement>('[role="cell"]:last-child')!.click());
        await press(row, 'Enter');

        expect(row.hasAttribute('tabindex')).toBe(false);
        expect(row.className).toContain('hover:bg-surface-hover');
        expect(clicks).toBe(1);
    });

    test('is no tab stop without a click handler', async () => {
        const row = await mount(
            <Table.Root label="Projects" columns={COLUMNS}>
                <Table.Row>
                    <Table.Cell>Site</Table.Cell>
                </Table.Row>
            </Table.Root>
        );

        expect(row.hasAttribute('tabindex')).toBe(false);
        expect(row.className).not.toContain('hover:bg-surface-hover');
    });
});
