import { Tooltip } from '@adecore/ui';
import { useState, type ReactNode } from 'react';

function cutOff(question: Element | null | undefined): Element | null {
    return question && question.scrollHeight > question.clientHeight ? question : null;
}

/* The whole of a question the text field cuts off, while the pointer is on it or a key selected it. */
export function QuestionHint({ children }: { children: ReactNode }) {
    const [question, setQuestion] = useState<Element | null>(null);

    return (
        <div
            onPointerOver={(e) => setQuestion(cutOff((e.target as Element).closest('.cm-quote-text')))}
            onPointerLeave={() => setQuestion(null)}
            onKeyUp={(e) => setQuestion(cutOff(e.currentTarget.querySelector('.cm-quote-selected .cm-quote-text')))}
            onBlur={() => setQuestion(null)}
        >
            {children}
            {question !== null && <Tooltip open anchor={question} label={question.textContent} />}
        </div>
    );
}
