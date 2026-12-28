import { Icon } from '@adecore/ui';
import { GitFork } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHostChatPlace } from '../../../host/host-hooks';
import { useForkIdsAfter } from '../../forks';
import { Line } from './Line';
import { LINE_CHILDREN } from './line-look';

/* Under a turn that forks went on after: how many, and the way over to each of them behind it. */
export function ForksRow({ chatId, turnId }: { chatId: string; turnId: string }) {
    const { t } = useTranslation('agent-chat');
    const [open, setOpen] = useState(false);
    const forks = useForkIdsAfter(chatId, turnId);

    if (forks.length === 0) {
        return null;
    }

    return (
        <div>
            <Line icon={<Icon icon={GitFork} size={12} />} open={open} onToggle={() => setOpen((was) => !was)}>
                <span className="min-w-0 truncate tabular-nums">{t('work.forksAfter', { count: forks.length })}</span>
            </Line>
            {open && (
                <div className={LINE_CHILDREN}>
                    {forks.map((forkId) => (
                        <ForkLine key={forkId} forkId={forkId} />
                    ))}
                </div>
            )}
        </div>
    );
}

/* A fork no longer in this project has nowhere to lead, so it only says it is there. */
function ForkLine({ forkId }: { forkId: string }) {
    const { t } = useTranslation('agent-chat');
    const place = useHostChatPlace(forkId);

    if (place.title === null) {
        return <Line icon={<Icon icon={GitFork} size={12} />}>{t('fork.pill.label')}</Line>;
    }

    return (
        <button
            type="button"
            className="-mx-2 flex w-[calc(100%+16px)] rounded-lg px-2 py-1 text-left text-xs text-text hover:bg-surface-hover"
            onClick={place.go}
        >
            <span className="truncate">{place.title}</span>
        </button>
    );
}
