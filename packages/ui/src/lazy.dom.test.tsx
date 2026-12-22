import { describe, expect, spyOn, test } from 'bun:test';
import { act, createElement } from 'react';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { lazyNamed, onLazyOpenError } from './lazy.tsx';
import { LazyBoundary } from './LazyBoundary.tsx';

describe('a lazy boundary', () => {
    test('shows the module as soon as it lands, where React would hold a retry back until 300 ms after the fallback', async () => {
        const { createRoot } = await import('react-dom/client');
        const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const acting = scope.IS_REACT_ACT_ENVIRONMENT;
        // Under `act` React never throttles, so the boundary is drawn the way a page draws it.
        scope.IS_REACT_ACT_ENVIRONMENT = false;
        let land!: () => void;

        const landed = new Promise<void>((resolve) => {
            land = resolve;
        });

        const Surface = lazyNamed(async () => {
            await landed;

            return { Surface: () => createElement('p', null, 'here') };
        }, 'Surface');

        const container = document.createElement('div');
        const root = createRoot(container);

        const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

        try {
            root.render(createElement(LazyBoundary, { fallback: 'waiting' }, createElement(Surface)));

            for (let i = 0; i < 20 && container.textContent !== 'waiting'; i++) {
                await tick();
            }

            expect(container.textContent).toBe('waiting');

            land();

            for (let i = 0; i < 20 && container.textContent !== 'here'; i++) {
                await tick();
            }

            expect(container.textContent).toBe('here');
        } finally {
            root.unmount();
            scope.IS_REACT_ACT_ENVIRONMENT = acting;
        }
    });
});

describe('a module that fails to load', () => {
    const drawing = async (load: () => Promise<{ Surface: () => ReturnType<typeof createElement> }>, run: (page: HTMLElement) => Promise<void>) => {
        const { createRoot } = await import('react-dom/client');
        const Surface = lazyNamed(load, 'Surface', { prefetch: false });
        const container = document.createElement('div');
        document.body.append(container);
        // The boundary logs what it caught, and React what it recovered from.
        const logged = spyOn(console, 'error').mockImplementation(() => undefined);
        const root = createRoot(container);

        try {
            await act(async () =>
                root.render(
                    <ErrorBoundary label="Could not show this">
                        <LazyBoundary>
                            <Surface />
                        </LazyBoundary>
                    </ErrorBoundary>
                )
            );

            await run(container);
        } finally {
            await act(async () => root.unmount());
            container.remove();
            logged.mockRestore();
        }
    };

    const retry = (page: HTMLElement) => act(async () => page.querySelector('button')?.click());

    test('is loaded a second time before anyone sees or hears of it', async () => {
        const reported: unknown[] = [];
        const stop = onLazyOpenError((error) => reported.push(error));
        let loads = 0;

        await drawing(
            async () => {
                loads++;

                if (loads === 1) {
                    throw new TypeError('Failed to fetch');
                }

                return { Surface: () => createElement('p', null, 'here') };
            },
            async (page) => {
                expect(page.textContent).toBe('here');
            }
        );

        stop();

        expect(loads).toBe(2);
        expect(reported).toEqual([]);
    });

    test('shows its error, and loads again on every retry until it lands', async () => {
        let loads = 0;

        await drawing(
            async () => {
                loads++;

                if (loads <= 4) {
                    throw new TypeError(`Failed to fetch, load ${loads}`);
                }

                return { Surface: () => createElement('p', null, 'here') };
            },
            async (page) => {
                expect(page.textContent).toContain('load 2');

                await retry(page);

                expect(page.textContent).toContain('load 4');
                expect(loads).toBe(4);

                await retry(page);

                expect(page.textContent).toBe('here');
            }
        );
    });

    test('is not loaded again when its style sheet failed, which Vite would leave out', async () => {
        let loads = 0;

        await drawing(
            async () => {
                loads++;

                throw new Error('Unable to preload CSS for /assets/surface.css');
            },
            async (page) => {
                await retry(page);

                expect(page.textContent).toContain('Unable to preload CSS');
                expect(loads).toBe(1);
            }
        );
    });
});
