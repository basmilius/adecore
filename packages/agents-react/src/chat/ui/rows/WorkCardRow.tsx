import type { ChatThinkingItem, ChatToolItem } from '@adecore/agent-contracts';
import { ErrorBoundary } from '@adecore/ui';
import clsx from 'clsx';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost, type ToolRunCard, type ToolRunStep } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { summarizeAside } from '../../logic/card-rows';
import { rowTime } from '../../logic/thread-cards';
import { cardStepsOf } from '../../logic/tool-looks';
import { useTimelineFlash } from '../../timeline-flash';
import { rowRhythm } from './row-rhythm';

type CardRow = Extract<TimelineRow, { kind: 'work-card' }>;

/* A row between two calls of a card, which a jump lights up as it does a row of the thread. */
function RowBetween({ chatId, row, previous, children }: { chatId: string; row: TimelineRow; previous: TimelineRow | null; children: ReactNode }) {
    const { keyOf } = useChatScope();
    const flash = useTimelineFlash((s) => (s.target?.key === keyOf(chatId) && s.target.rowId === row.id && !s.target.block ? s.target.nonce : null));

    return (
        <div data-item-id={row.id} className={clsx('relative', rowRhythm(row, previous))}>
            {flash !== null && <span key={flash} className="chat-flash pointer-events-none absolute inset-0 rounded-lg" aria-hidden />}
            {children}
        </div>
    );
}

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

    const rowsAfter = new Map(between?.map(({ after, rows }) => [after, rows]));

    const steps = cardStepsOf(items, toolLooks).flatMap((step): ToolRunStep[] => {
        const rows = rowsAfter.get(step.id);

        if (rows === undefined) {
            return [step];
        }

        const content = rows.map((row, index) => (
            <RowBetween key={row.id} chatId={chatId} row={row} previous={rows[index - 1] ?? null}>
                {draw(row)}
            </RowBetween>
        ));

        return [step, { kind: 'aside', id: `aside-${step.id}`, ...summarizeAside(rows), content, createdAt: rowTime(rows[0]!) ?? step.createdAt }];
    });

    return (
        <ErrorBoundary label={t('timeline.cardFailed')} resetKeys={[items, between]} compact className="relative rounded-lg">
            <Card scopeId={scopeId} chatId={chatId} steps={steps} latest={latest} expanded={expanded} onToggle={onToggle} />
        </ErrorBoundary>
    );
}
