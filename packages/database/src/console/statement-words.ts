import type { Engine } from '../protocol/index.ts';
import { tokenize } from '../sql-split.ts';

const VERBS_BEHIND_WITH: ReadonlySet<string> = new Set(['SELECT', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE']);

/* A word of a statement in upper case, and how many parentheses it stands in. */
interface Word {
    readonly word: string;
    readonly depth: number;
}

export function wordsOf(sql: string, engine: Engine): Word[] {
    const words: Word[] = [];
    let depth = 0;

    for (const token of tokenize(sql, engine)) {
        const text = sql.slice(token.start, token.end);

        if (token.kind === 'word') {
            words.push({ word: text.toUpperCase(), depth });
        } else if (token.kind === 'punct' && text === '(') {
            depth += 1;
        } else if (token.kind === 'punct' && text === ')') {
            depth = Math.max(0, depth - 1);
        }
    }

    return words;
}

/* The word that says what a statement does: its first one, or behind a `WITH` the first verb outside any parentheses. */
export function verbOf(words: readonly Word[]): string | undefined {
    const first = words[0]?.word;

    if (first !== 'WITH') {
        return first;
    }

    return words.find(({ word, depth }) => depth === 0 && VERBS_BEHIND_WITH.has(word))?.word;
}
