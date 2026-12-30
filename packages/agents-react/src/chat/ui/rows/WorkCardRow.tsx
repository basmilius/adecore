import type { ChatThinkingItem, ChatToolItem } from '@adecore/agent-contracts';
import { ErrorBoundary } from '@adecore/ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost, type ToolRunCard, type ToolRunStep } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { summarizeAside } from '../../logic/card-rows';
import { rowTime } from '../../logic/thread-cards';
import { cardStepsOf } from '../../logic/tool-looks';
import { rowRhythm } from './row-rhythm';

type CardRow = Extract<TimelineRow, { kind: 'work-card' }>;

/* A run of calls as the host's own card, behind a boundary, so a card that throws leaves the thread standing. */
export function WorkCardRow({
    chatId,
    card,
    items,
    between,
    latest,
    expanded,
    onToggle,
    draw
}: {
    chatId: string;
    card: ToolRunCard;
    items: ReadonlyArray<ChatToolItem | ChatThinkingItem>;
    between?: CardRow['between'];
    latest: boolean;
    expanded: boolean;
    onToggle(): void;
    /* Draws a row of `between` as the thread draws it. */
    draw(row: TimelineRow): ReactNode;
}) {
    const { t } = useTranslation('agent-chat');
    const { id: scopeId } = useChatScope();
    const { toolLooks } = useChatHost();
    const { Card } = card;

    const steps = cardStepsOf(items, toolLooks).flatMap((step): ToolRunStep[] => {
        const aside = between?.find(({ after }) => after === step.id);

        if (aside === undefined) {
            return [step];
        }

        const { rows } = aside;

        const content = rows.map((row, index) => (
            <div key={row.id} data-item-id={row.id} className={rowRhythm(row, rows[index - 1] ?? null)}>
                {draw(row)}
            </div>
        ));

        return [step, { kind: 'aside', id: `aside-${step.id}`, ...summarizeAside(rows), content, createdAt: rowTime(rows[0]!) ?? step.createdAt }];
    });

    return (
        <ErrorBoundary label={t('timeline.cardFailed')} resetKeys={[items, between]} compact className="relative rounded-lg">
            <Card scopeId={scopeId} chatId={chatId} steps={steps} latest={latest} expanded={expanded} onToggle={onToggle} />
        </ErrorBoundary>
    );
}
