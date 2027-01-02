export const openers: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/* Words after which a `/` starts a regex and a `{` an object or a block, not a division or a statement end. */
const expressionWords = new Set(['return', 'throw', 'case', 'yield', 'await', 'new', 'delete', 'typeof', 'void', 'in', 'of', 'instanceof']);
const expressionInitials = new Set([...expressionWords].map((word) => word[0]));
const expressionPunctuation = new Set('=,:;!?+-*%&|^~<>');

/* Whether a `#` at this index stands where a word would start, after whitespace, a separator or an opener. */
export function startsWord(text: string, at: number): boolean {
    return at === 0 || /[\s;|&(]/.test(text[at - 1]!);
}

/*
 * What a language's comments and braces look like to the lexer. The lists are positive: a language
 * nobody listed has no comment syntax, so a `/*` in a YAML value or a `#` in shell never reads as
 * the wrong comment for the rest of the file. The ids are the ones Shiki gives the editor.
 */
interface LanguageRules {
    slash: boolean;
    /* `any` is a comment wherever it stands, `boundary` only at the start of a word, which keeps `$#` and `${#list}` in shell code. */
    hash: false | 'any' | 'boundary';
    dash: boolean;
    block: boolean;
    markup: boolean;
    /* Blocks are in braces, so a statement may be left open and a `case` label opens a block. */
    braced: boolean;
}

const NO_RULES: LanguageRules = { slash: false, hash: false, dash: false, block: false, markup: false, braced: false };
const languageRules = new Map<string, LanguageRules>();

function register(ids: string, rules: Partial<LanguageRules>): void {
    for (const id of ids.split(' ')) {
        languageRules.set(id, { ...NO_RULES, ...rules });
    }
}

register(
    'typescript javascript typescriptreact javascriptreact tsx jsx ts js mjs cjs mts cts java c cpp c++ csharp cs go rust rs swift kotlin kt scala dart zig groq prisma astro svelte objective-c objc glsl hlsl wgsl proto protobuf scss less jsonc json5',
    { slash: true, block: true, braced: true }
);

register('php', { slash: true, hash: 'any', block: true, braced: true });
register('vue', { slash: true, block: true, markup: true, braced: true });
register('hcl terraform', { slash: true, hash: 'any', block: true, braced: true });
register('css', { block: true });
register('html xml svg xsl markdown md mdx', { markup: true });
register('python py toml ruby rb dotenv ignore nix powershell ps1 properties julia jl elixir ex exs coffeescript coffee', { hash: 'any' });
register('shellscript shell sh bash zsh fish yaml yml make makefile docker dockerfile cmake', { hash: 'boundary' });
register('perl r graphql', { hash: 'any', braced: true });
register('sql', { dash: true, block: true });
register('lua haskell hs', { dash: true });

function rulesOf(language: string): LanguageRules {
    return languageRules.get(language.toLowerCase()) ?? NO_RULES;
}

/* What the bracket and typing lexers read of a language, looked up once per scan. */
export interface LexerRules {
    script: boolean;
    php: boolean;
    hash: boolean;
    hashAtWordStart: boolean;
    dash: boolean;
    slash: boolean;
    block: boolean;
    markup: boolean;
}

export function lexerRules(language: string): LexerRules {
    const rules = rulesOf(language);

    return {
        script: isScript(language),
        php: isPhp(language),
        hash: hasHashComments(language),
        hashAtWordStart: rules.hash === 'boundary',
        dash: rules.dash,
        slash: rules.slash,
        block: rules.block,
        markup: rules.markup
    };
}

/* JavaScript and TypeScript in every spelling, without the languages that only embed them. */
export function isPlainScript(language: string): boolean {
    return /^(typescript|javascript|typescriptreact|javascriptreact|tsx|jsx|ts|js|mjs|cjs|mts|cts)$/i.test(language);
}

export function isScript(language: string): boolean {
    return isPlainScript(language) || /^vue$/i.test(language);
}

export function isPhp(language: string): boolean {
    return /^php$/i.test(language);
}

export function hasHashComments(language: string): boolean {
    return rulesOf(language).hash !== false;
}

export function isBraced(language: string): boolean {
    return rulesOf(language).braced;
}

/* Languages whose indentation follows their brackets, which Auto-indent Lines can work out. */
export function indentsByBrackets(language: string): boolean {
    return (isBraced(language) && !/^(svelte|astro)$/i.test(language)) || /^css$/i.test(language);
}

export function hasSmartSemicolon(language: string): boolean {
    return isPlainScript(language) || isPhp(language);
}

export function isWordCharacter(character: string): boolean {
    const code = character.charCodeAt(0);

    if (code < 128) {
        return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95 || code === 36;
    }

    return /[\p{L}\p{N}_$]/u.test(character);
}

export function startsExpression(word: string): boolean {
    return expressionWords.has(word);
}

/* `startsExpression` for the word from `from` to `to` in `text`, which cuts the word out only when it could be one. */
export function startsExpressionAt(text: string, from: number, to: number): boolean {
    return to - from >= 2 && to - from <= 10 && expressionInitials.has(text[from]!) && expressionWords.has(text.slice(from, to));
}

/* Whether what follows a punctuation character is an expression, so a `/` there is a regex. */
export function startsExpressionAfter(character: string): boolean {
    return expressionPunctuation.has(character);
}

/* The character that ends a statement in a language, or null where a line break does. */
export function statementTerminator(language: string): ';' | null {
    return isPlainScript(language) || /^(php|java|c|cpp|c\+\+|csharp|cs|rust|rs|dart|zig|glsl|hlsl|wgsl|scala)$/i.test(language) ? ';' : null;
}
