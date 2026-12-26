import { describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import { act, createRef, useEffect, useState } from 'react';
import { testPage } from '../render.fixture.test.tsx';
import { UIProvider } from '../UIProvider.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';

describe('a confirm dialog', () => {
    const { render } = testPage();

    test('puts its className and ref on the popup', async () => {
        const ref = createRef<HTMLDivElement>();

        await render(
            <UIProvider i18n={i18next}>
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

        await render(
            <UIProvider i18n={i18next}>
                <Removal />
            </UIProvider>
        );

        await press('Remove');
        await press('Cancel');
        await act(async () => ask('second'));
        await act(async () => step.resolve());

        expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Remove second');
    });
});
