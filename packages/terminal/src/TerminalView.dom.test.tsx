import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act, createRef } from 'react';
import type { Root } from 'react-dom/client';
import type { TerminalViewHandle } from './TerminalView.tsx';

interface FakeTerminalOptions {
    theme?: Record<string, string>;
    fontFamily?: string;
    fontSize?: number;
    lineHeight?: number;
    disableStdin?: boolean;
    cursorBlink?: boolean;
    convertEol?: boolean;
    scrollback?: number;
    macOptionIsMeta?: boolean;
}

const fitCalls: number[] = [];
const optionWrites: { key: string; value: unknown }[] = [];

class FakeFitAddon {
    fit(): void {
        fitCalls.push(1);
    }
}

class FakeTerminal {
    element: HTMLElement | null = null;
    cols = 80;
    rows = 24;
    options: FakeTerminalOptions;
    buffer = {
        active: {
            viewportY: 0,
            getLine: () => undefined
        }
    };
    _core = {
        _renderService: {
            dimensions: {
                css: {
                    cell: { height: 17 }
                }
            }
        }
    };

    constructor(initial: FakeTerminalOptions = {}) {
        const backing: FakeTerminalOptions = { ...initial };

        this.options = new Proxy(backing, {
            set: (target, property, value) => {
                if (typeof property === 'string') {
                    optionWrites.push({ key: property, value });
                }

                (target as Record<PropertyKey, unknown>)[property] = value;

                return true;
            }
        });
    }

    loadAddon(): void {}

    open(host: HTMLElement): void {
        if (host.clientWidth === 0) {
            Object.defineProperty(host, 'clientWidth', { configurable: true, value: 480 });
            Object.defineProperty(host, 'clientHeight', { configurable: true, value: 180 });
        }

        const inner = document.createElement('div');
        host.append(inner);
        this.element = inner;
    }

    onData(): { dispose(): void } {
        return { dispose: () => {} };
    }

    registerLinkProvider(): { dispose(): void } {
        return { dispose: () => {} };
    }

    resize(cols: number, rows: number): void {
        this.cols = cols;
        this.rows = rows;
    }

    write(_data: string, done?: () => void): void {
        done?.();
    }

    focus(): void {}
    blur(): void {}
    paste(): void {}
    selectAll(): void {}
    getSelection(): string {
        return '';
    }
    dispose(): void {}
}

mock.module('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
mock.module('@xterm/addon-fit', () => ({ FitAddon: FakeFitAddon }));

const { TerminalView } = await import('./TerminalView.tsx');

describe('a mounted terminal view', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        fitCalls.length = 0;
        optionWrites.length = 0;
        document.documentElement.className = '';
        document.documentElement.removeAttribute('style');
        document.documentElement.removeAttribute('data-theme');
        container = document.createElement('div');
        document.body.append(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        document.documentElement.className = '';
        document.documentElement.removeAttribute('style');
        document.documentElement.removeAttribute('data-theme');
    });

    const mount = async (props: { fontSize?: number; lineHeight?: number; label?: string } = {}) => {
        const { createRoot } = await import('react-dom/client');
        const ref = createRef<TerminalViewHandle>();
        root = createRoot(container);

        await act(async () => {
            root.render(<TerminalView ref={ref} {...props} />);
        });

        return { ref };
    };

    test('skips refit on unrelated html class and style mutations, and refits when theme or font changes', async () => {
        const { ref } = await mount({ fontSize: 13, lineHeight: 1 });
        const terminal = ref.current?.terminal as unknown as FakeTerminal | null;
        expect(terminal).toBeInstanceOf(FakeTerminal);
        expect(fitCalls).toHaveLength(1);

        optionWrites.length = 0;

        // Unrelated class and inline style toggles on <html> must not rewrite options or refit.
        await act(async () => {
            document.documentElement.classList.add('is-dragging');
            document.documentElement.style.cursor = 'grabbing';
        });

        expect(fitCalls).toHaveLength(1);
        expect(optionWrites).toEqual([]);

        // Changing a terminal theme token updates theme and refits once.
        await act(async () => {
            document.documentElement.style.setProperty('--term-bg', '#111111');
        });

        expect(fitCalls).toHaveLength(2);
        expect(optionWrites.map((entry) => entry.key)).toEqual(['theme']);
        expect(terminal?.options.theme?.background).toBe('#111111');

        optionWrites.length = 0;

        // Changing the terminal font token updates fontFamily and refits once.
        await act(async () => {
            document.documentElement.style.setProperty('--term-font', '"Fira Code", monospace');
        });

        expect(fitCalls).toHaveLength(3);
        expect(optionWrites.map((entry) => entry.key)).toEqual(['fontFamily']);
        expect(terminal?.options.fontFamily).toBe('"Fira Code", monospace');

        optionWrites.length = 0;

        // Changing fontSize or lineHeight props updates only the changed option and refits.
        await act(async () => {
            root.render(<TerminalView ref={ref} fontSize={15} lineHeight={1} />);
        });

        expect(fitCalls).toHaveLength(4);
        expect(optionWrites).toEqual([{ key: 'fontSize', value: 15 }]);

        optionWrites.length = 0;

        await act(async () => {
            root.render(<TerminalView ref={ref} fontSize={15} lineHeight={1.2} />);
        });

        expect(fitCalls).toHaveLength(5);
        expect(optionWrites).toEqual([{ key: 'lineHeight', value: 1.2 }]);
    });

    test('falls back to --font-mono when --term-font is unset or blank, and marks a named region only with a label', async () => {
        document.documentElement.style.setProperty('--font-mono', '"Geist Mono", monospace');
        document.documentElement.style.setProperty('--term-font', '  ');
        const { ref } = await mount({ label: 'Build output' });
        const terminal = ref.current?.terminal as unknown as FakeTerminal | null;
        expect(terminal?.options.fontFamily).toBe('"Geist Mono", monospace');
        expect(container.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe('Build output');

        await act(async () => {
            root.render(<TerminalView ref={ref} />);
        });
        expect(container.querySelector('[role="region"]')).toBeNull();
    });

    test('clears the handle terminal getter after unmount', async () => {
        const { ref } = await mount();
        const handle = ref.current!;
        expect(handle.terminal).toBeInstanceOf(FakeTerminal);

        await act(async () => root.unmount());
        expect(handle.terminal).toBeNull();
    });
});
