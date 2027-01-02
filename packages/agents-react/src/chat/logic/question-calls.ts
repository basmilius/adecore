import { isRecord } from '@adecore/utils/record';
import type { ChatThreadItem } from '../../chat-sink';

/* What was asked, which the call and the question it put both hold; neither names the other. */
function askedKey(turnId: string | null, questions: readonly unknown[]): string {
    return JSON.stringify([turnId, ...questions.map((asked) => (isRecord(asked) && typeof asked.question === 'string' ? asked.question : ''))]);
}

/* What a call asks: a list of questions (Claude Code), or the one question of a chat over a plain API. */
function questionsOf(item: ChatThreadItem): readonly unknown[] {
    if (item.kind !== 'tool' || item.name !== 'AskUserQuestion' || !isRecord(item.input)) {
        return [];
    }

    const { question, questions } = item.input;

    if (Array.isArray(questions)) {
        return questions.filter(isRecord);
    }

    return typeof question === 'string' ? [item.input] : [];
}

/*
 * The calls that put a question to the person, by item id, where that question stands in the thread itself. The
 * question says everything the call does, so the thread draws no line for it and counts no step. A call that failed
 * before it asked anything keeps its line.
 */
export function questionCallsOf(items: readonly ChatThreadItem[]): ReadonlySet<string> {
    const asked = new Set(items.flatMap((item) => (item.kind === 'question' ? [askedKey(item.turnId, item.questions)] : [])));

    return new Set(
        items.flatMap((item) => {
            const questions = questionsOf(item);

            return questions.length > 0 && asked.has(askedKey(item.turnId, questions)) ? [item.id] : [];
        })
    );
}
