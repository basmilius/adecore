import { Dialog } from '@adecore/ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/*
 * The frame of the usage page, wider than the settings for the chart and the breakdown. What goes in
 * it mounts only while it is open, so nothing is scanned behind a closed dialog.
 */
export function UsageDialog({ open, onOpenChange, children }: { open: boolean; onOpenChange(open: boolean): void; children: ReactNode }) {
    const { t } = useTranslation('agent-usage');

    return (
        <Dialog.Root open={open} onOpenChange={onOpenChange}>
            <Dialog.Popup className="flex h-[820px] w-[1080px] flex-col">
                {children}
                <Dialog.Description className="sr-only">{t('dialog.description')}</Dialog.Description>
            </Dialog.Popup>
        </Dialog.Root>
    );
}
