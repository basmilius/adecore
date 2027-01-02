import type { ChatMessagePart } from '@adecore/agent-contracts';
import { Tooltip } from '@adecore/ui';
import clsx from 'clsx';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatScope } from '../../../scope';
import { questionWords } from '../../quote';
import { jumpToTimelineItem } from '../../timeline-scroll';

/* The mark in front of an answer, which the text field draws too (`.cm-answer-first`). */
function AnswerMark() {
    return (
        <svg
            className="mt-1 size-3.5 shrink-0 text-text-muted"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
        >
            <path d="m15 10 5 5-5 5" />
            <path d="M20 15H8.5a4.5 4.5 0 0 1 0-9H11" />
        </svg>
    );
}

/* A question as it was quoted, up to three lines of it. A click leads back to the reply it came from. */
function Question({ chatId, words, source }: { chatId: string; words: string; source: string | undefined }) {
    const { t } = useTranslation('agent-chat');
    const { keyOf } = useChatScope();
    const [missing, setMissing] = useState(false);
    const [cut, setCut] = useState(false);

    const question = questionWords(words).map(({ text, code }, index) =>
        code ? (
            <code key={index} className="rounded-sm bg-surface-sunken px-0.5 font-mono text-code">
                {text}
            </code>
        ) : (
            text
        )
    );

    const look = 'line-clamp-3 w-full rounded-sm text-left text-text-muted wrap-anywhere';
    const measure = (e: { currentTarget: HTMLElement }): void => setCut(e.currentTarget.scrollHeight > e.currentTarget.clientHeight);

    if (source === undefined) {
        return (
            <Tooltip label={words} disabled={!cut}>
                <div className={look} onPointerEnter={measure}>
                    {question}
                </div>
            </Tooltip>
        );
    }

    const goToSource = (): void => {
        setMissing(false);
        jumpToTimelineItem(keyOf(chatId), source, { flash: true, onMissing: () => setMissing(true) });
    };

    return (
        <>
            <Tooltip label={cut ? words : t('composer.quote.goToSource')}>
                <button type="button" className={clsx(look, 'hover:text-text')} onPointerEnter={measure} onFocus={measure} onClick={goToSource}>
                    {question}
                </button>
            </Tooltip>
            {missing && <div className="text-xs text-text-faint">{t('rows.user.quoteGone')}</div>}
        </>
    );
}

/* A sent message with quotes in the form it was written in: each question, its answer behind the mark, and other text at the margin. */
export function QuotedMessage({
    chatId,
    text,
    parts,
    draw
}: {
    chatId: string;
    text: string;
    parts: readonly ChatMessagePart[];
    draw(text: string): ReactNode;
}) {
    return (
        <div className="flex flex-col gap-2">
            {parts.map((part, index) => {
                if (part.kind === 'text') {
                    return <div key={index}>{draw(text.slice(part.from, part.to))}</div>;
                }

                const { answer, source } = part.quote;

                return (
                    <div key={index}>
                        <Question chatId={chatId} words={part.text} source={source?.itemId} />
                        {answer !== undefined && (
                            <div className="flex gap-2">
                                <AnswerMark />
                                <div className="min-w-0 grow">{draw(text.slice(answer.from, answer.to))}</div>
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
