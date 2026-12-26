import type { ScopeColors, ScopeStyle } from './types.ts';

/* The part of a TextMate theme's token colors this reads. */
export interface ThemeRule {
    readonly scope?: string | readonly string[];
    /* Themes come from anywhere, and some have a rule without settings. */
    readonly settings?: { readonly foreground?: string; readonly fontStyle?: string };
}

const FONT_STYLES: Record<string, number> = { italic: 1, bold: 2, underline: 4, strikethrough: 8 };

function fontStyleOf(text: string | undefined): number {
    return (text ?? '').split(/\s+/).reduce((flags, word) => flags | (FONT_STYLES[word] ?? 0), 0);
}

function nameMatches(selector: string, scope: string): boolean {
    return scope === selector || scope.startsWith(`${selector}.`);
}

/*
 * How well a selector fits a stack of scopes, outermost first, or null when it does not. As in a
 * TextMate theme the last word has to match the innermost scope and the words before it some outer
 * ones in order; the longer the name it matched, the better, and a selector with more words beats one
 * with fewer.
 */
function selectorScore(selector: string, stack: readonly string[]): number | null {
    const words = selector.trim().split(/\s+/);
    const last = words[words.length - 1]!;
    const innermost = stack[stack.length - 1];

    if (innermost === undefined || !nameMatches(last, innermost)) {
        return null;
    }

    let at = stack.length - 2;

    for (let word = words.length - 2; word >= 0; word--) {
        while (at >= 0 && !nameMatches(words[word]!, stack[at]!)) {
            at--;
        }

        if (at < 0) {
            return null;
        }

        at--;
    }

    return last.length * 100 + words.length;
}

/*
 * What a theme draws a scope stack in, the way its own grammar's tokens are colored: the color and the
 * font style each come from the rule that fits best of those that set them, and a later rule beats an
 * equal one. Undefined where no rule colors it, which is where the editor keeps what the grammar said.
 */
export function scopeColorsOf(rules: readonly ThemeRule[]): ScopeColors {
    const flat = rules.flatMap((rule) =>
        (typeof rule.scope === 'string' ? rule.scope.split(',') : (rule.scope ?? [])).map((selector) => ({
            selector: selector.trim(),
            color: rule.settings?.foreground,
            fontStyle: rule.settings?.fontStyle
        }))
    );

    const cache = new Map<string, ScopeStyle | undefined>();

    return (stack) => {
        const key = stack.join(' ');

        if (cache.has(key)) {
            return cache.get(key);
        }

        const fitting = flat
            .flatMap((entry) => {
                const score = entry.selector === '' ? null : selectorScore(entry.selector, stack);

                return score === null ? [] : [{ ...entry, score }];
            })
            .sort((left, right) => left.score - right.score);

        // The sort keeps the order of the rules at an equal score, so the last fit is the later rule.
        const color = fitting.findLast((entry) => entry.color)?.color;
        const fontStyle = fitting.findLast((entry) => entry.fontStyle !== undefined)?.fontStyle;
        const style = color === undefined ? undefined : { color, fontStyle: fontStyleOf(fontStyle) };
        cache.set(key, style);

        return style;
    };
}
