import { Button, Spinner } from '@adecore/ui';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../attachments';
import { threadMenuActions } from '../../logic/thread-menu-actions';
import { wholeMenu, type Whole } from './use-whole';

interface WholeBarProps<T> {
    whole: Whole<T>;
    label: string;
    failedLabel: string;
    bytes?: number | undefined;
}

/* The line under a beginning that offers the rest: its size when known, and a retry after a failure. */
export function WholeBar<T>({ whole, label, failedLabel, bytes }: WholeBarProps<T>) {
    const { t } = useTranslation('agent-chat');
    const { state, load } = whole;

    if (load === null || state.status === 'loaded') {
        return null;
    }

    const failed = state.status === 'failed';
    const loading = state.status === 'loading';

    return (
        <div ref={threadMenuActions(wholeMenu(whole, label))} className="flex items-center gap-2 py-1.5 font-sans text-xs text-text-faint">
            {failed && <span className="text-status-error">{failedLabel}</span>}
            {!failed && bytes !== undefined && <span>{t('work.wholeSize', { size: formatBytes(bytes) })}</span>}
            <Button size="xs" variant="secondary" disabled={loading} onClick={load}>
                {loading && <Spinner size={12} />}
                {failed ? t('work.retry') : label}
            </Button>
        </div>
    );
}
