import type { ChatAssistantItem, ChatItem } from '@adecore/agent-contracts';
import type { UiNode } from '@adecore/intelligent-ui';

/* What Markdown and quotes leave behind the last word of a line. */
const TRAILING_MARKS = /[\s*_~`"'\u2018\u2019\u201c\u201d\u00bb)\]]+$/u;

/* A heading, a quote, a table row and the end of a fence say something about a question at most, and never ask one. */
const NO_SENTENCE = /^\s*(?:#|>|\||```|~~~)/;

/*
 * Whether a finished reply ends by asking the person something. A CLI has a request of its own for a question that holds
 * its turn; one it only writes leaves no mark, so this reads the last line and nothing before it. A question with more
 * text after it counts as none: missing one lets the queue go on as it always did, and a wrong one keeps a person's work
 * standing still.
 */
export function textAsks(text: string): boolean {
    const last = text.trimEnd().split('\n').at(-1) ?? '';

    return !NO_SENTENCE.test(last) && /[?\uff1f\u061f]$/u.test(last.replace(TRAILING_MARKS, ''));
}

function offersChoice(node: UiNode): boolean {
    return node.type === 'Choices' || node.children.some(offersChoice);
}

/* A choice the reply offers in a UI block asks as well, until the person made it. */
function replyAsks(reply: Pick<ChatAssistantItem, 'text' | 'ui' | 'uiAnswers'>): boolean {
    const offers = (reply.ui ?? []).some((block) => reply.uiAnswers?.[block.id] === undefined && block.nodes.some(offersChoice));

    return offers || textAsks(reply.text);
}

/* Whether the turn ended with a question to the person: its last word is a reply that asks, and no call came after it. */
export function turnAsks(items: readonly ChatItem[], turnId: string): boolean {
    const last = items.findLast(
        (item) => item.turnId === turnId && (item.kind === 'assistant' || item.kind === 'tool' || item.kind === 'subagent') && !item.parentToolUseId
    );

    return last?.kind === 'assistant' && replyAsks(last);
}
