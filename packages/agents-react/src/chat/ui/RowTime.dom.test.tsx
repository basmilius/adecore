import { expect, test } from 'bun:test';
import { UIProvider } from '@adecore/ui';
import { formatClock, formatDateTime } from '@adecore/ui/format';
import i18next from 'i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { RowTime } from './RowTime';
import { TIMESTAMP_FORMAT } from './timestamp-format';

const SAMPLE_AT = Date.UTC(2026, 4, 15, 14, 30, 0);

async function mounted(run: (container: HTMLDivElement) => Promise<void>): Promise<void> {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
        await act(async () => {
            root.render(
                <UIProvider i18n={i18next}>
                    <RowTime at={SAMPLE_AT} />
                </UIProvider>
            );
        });

        await run(container);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
}

test('RowTime skips mounting its tooltip until pointerenter, then shows and closes the formatted timestamp', async () => {
    await mounted(async (container) => {
        const time = container.querySelector('time')!;
        expect(time.textContent).toBe(formatClock(SAMPLE_AT));
        expect(document.querySelector('[role="tooltip"]') === null).toBe(true);

        await act(async () => {
            time.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });

        const tooltip = document.querySelector('[role="tooltip"]');
        expect(tooltip !== null).toBe(true);
        expect(tooltip?.textContent).toBe(formatDateTime(SAMPLE_AT, TIMESTAMP_FORMAT));

        await act(async () => {
            container.querySelector('time')!.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
        });

        expect(document.querySelector('[role="tooltip"]') === null).toBe(true);
    });
});

test('RowTime lazy-mounts and opens its tooltip on keyboard focus', async () => {
    await mounted(async (container) => {
        const time = container.querySelector('time')!;
        expect(document.querySelector('[role="tooltip"]') === null).toBe(true);

        await act(async () => {
            time.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });

        const tooltip = document.querySelector('[role="tooltip"]');
        expect(tooltip !== null).toBe(true);
        expect(tooltip?.textContent).toBe(formatDateTime(SAMPLE_AT, TIMESTAMP_FORMAT));

        await act(async () => {
            container.querySelector('time')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        });

        expect(document.querySelector('[role="tooltip"]') === null).toBe(true);
    });
});
