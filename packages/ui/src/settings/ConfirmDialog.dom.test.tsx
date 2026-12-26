import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import { act, createRef, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { UIProvider } from '../UIProvider.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const i18n = i18next.createInstance();

await i18n.init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });

describe('a confirm dialog', () => {
    let root: Root;
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });

        container.remove();
    });

    test('puts its className and ref on the popup', async () => {
        const ref = createRef<HTMLDivElement>();

        await act(async () => {
            root.render(
                <UIProvider i18n={i18n}>
                    <ConfirmDialog
                        open
                        onOpenChange={() => {}}
                        title="Remove the machine"
                        description="Its sessions stop."
                        confirmLabel="Remove"
                        onConfirm={async () => {}}
                        className="confirm-under-test"
                        ref={ref}
                    />
                </UIProvider>
            );
        });

        expect(ref.current).not.toBeNull();
        expect(ref.current!.classList.contains('confirm-under-test')).toBe(true);
        expect(ref.current!.textContent).toContain('Remove the machine');
    });

    test('leaves the next question open when the step of a canceled one resolves', async () => {
        const step = Promise.withResolvers<void>();
        let ask: (target: string) => void = () => {};

        function Removal() {
            const [target, setTarget] = useState<string | null>('first');

            useEffect(() => {
                ask = setTarget;
            }, []);

            return (
                <ConfirmDialog
                    open={target !== null}
                    onOpenChange={() => setTarget(null)}
                    title={`Remove ${target}`}
                    description="Its sessions stop."
                    confirmLabel="Remove"
                    onConfirm={() => step.promise}
                />
            );
        }

        const press = async (label: string): Promise<void> => {
            await act(async () => {
                [...document.querySelectorAll('button')].find((button) => button.textContent === label)!.click();
            });
        };

        await act(async () => {
            root.render(
                <UIProvider i18n={i18n}>
                    <Removal />
                </UIProvider>
            );
        });

        await press('Remove');
        await press('Cancel');
        await act(async () => ask('second'));
        await act(async () => step.resolve());

        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Remove second');
    });
});
