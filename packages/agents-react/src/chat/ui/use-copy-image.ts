import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../host/host';
import { copyImage } from '../image-copy';

/* Copies a picture, and says so when it could not: nothing else on screen shows that a copy failed. */
export function useCopyImage(): (source: string | Blob) => Promise<boolean> {
    const { t } = useTranslation('agent-chat');
    const { notify } = useChatHost();

    return async (source) => {
        const copied = await copyImage(source);

        if (!copied) {
            notify({ kind: 'error', title: t('image.copyFailed') });
        }

        return copied;
    };
}
