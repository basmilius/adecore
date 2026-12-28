import type { ChatThinkingItem, ChatToolItem } from '@adecore/agent-contracts';
import { ErrorBoundary } from '@adecore/ui';
import { useTranslation } from 'react-i18next';
import { useChatHost, type ToolRunCard } from '../../../host/host';
import { useChatScope } from '../../../scope';
import { cardStepsOf } from '../../logic/tool-looks';

/* A run of calls as the host's own card, behind a boundary, so a card that throws leaves the thread standing. */
export function WorkCardRow({
    chatId,
    card,
    items,
    latest,
    expanded,
    onToggle
}: {
    chatId: string;
    card: ToolRunCard;
    items: ReadonlyArray<ChatToolItem | ChatThinkingItem>;
    latest: boolean;
    expanded: boolean;
    onToggle(): void;
}) {
    const { t } = useTranslation('agent-chat');
    const { id: scopeId } = useChatScope();
    const { toolLooks } = useChatHost();
    const steps = cardStepsOf(items, toolLooks);
    const { Card } = card;

    return (
        <ErrorBoundary label={t('timeline.cardFailed')} resetKeys={[items]} compact className="relative rounded-lg">
            <Card scopeId={scopeId} chatId={chatId} steps={steps} latest={latest} expanded={expanded} onToggle={onToggle} />
        </ErrorBoundary>
    );
}
