import { readFileSync } from 'node:fs';
import {
    attachmentImageMime,
    attachmentTokenRanges,
    fileToken,
    imageToken,
    isChatImage,
    numberedFiles,
    numberedImages,
    type ChatAttachment,
    type ChatAttachmentKind
} from '@adecore/agent-contracts';

interface UserMessageInput {
    promptId?: string;
    text: string;
    attachments?: ChatAttachment[];
    // Written before the text, for what the CLI has no flag for (`ultrathink`).
    prefix?: string;
    // Skills the person picked with `$`; the CLI runs one, and only from its own last text block.
    skills?: string[];
}

interface ImageBlock {
    type: 'image';
    source: { type: 'base64'; media_type: string; data: string };
}

/* The bytes of pictures one message carries; the ones past it go by path alone. */
const INLINE_IMAGE_BYTES = 32 * 1024 * 1024;

function isTokenStart(char: string | undefined): boolean {
    return char === undefined || /[\s([{"'*]/.test(char);
}

function isTokenEnd(char: string | undefined): boolean {
    return char === undefined || /[\s.,;:!?)\]}"'*]/.test(char);
}

/*
 * The spans of the text that are code, as `[start, end)` pairs, the way CommonMark reads them: a
 * fenced block, an indented block, and an inline span closed by a run of the same number of
 * backticks. A `$x` there is a shell variable or a literal, never a skill.
 */
function codeRanges(text: string): Array<[number, number]> {
    const blocks = blockRanges(text);
    const ranges = [...blocks];
    let from = 0;

    for (const [start, end] of [...blocks, [text.length, text.length] as [number, number]]) {
        // A span ends with its paragraph. The split keeps the blank lines, so the parts add up to the whole.
        for (const part of text.slice(from, start).split(/(\n[ \t\r]*(?=\n))/)) {
            for (const [spanStart, spanEnd] of inlineRanges(part)) {
                ranges.push([from + spanStart, from + spanEnd]);
            }

            from += part.length;
        }

        from = end;
    }

    return ranges;
}

/* The width of a line's leading whitespace in columns (a tab runs to the next multiple of four) and the rest of the line. */
function splitIndent(line: string): { columns: number; rest: string } {
    let columns = 0;
    let index = 0;

    for (; index < line.length; index++) {
        if (line[index] === ' ') {
            columns++;
        } else if (line[index] === '\t') {
            columns += 4 - (columns % 4);
        } else {
            break;
        }
    }

    return { columns, rest: line.slice(index) };
}

/*
 * Fenced blocks (three or more backticks or tildes, indented up to three columns, closed by a fence
 * of the same character that is at least as long and has only spaces after it; an unclosed one runs
 * to the end) and indented blocks (four columns, which cannot interrupt a paragraph). Inside a list item the columns
 * count from where the text of that item starts.
 */
function blockRanges(text: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    // The columns where the text of each open list item starts, the innermost last.
    const items: number[] = [];
    let fence: { char: string; length: number; start: number } | null = null;
    let afterParagraph = false;
    let offset = 0;

    for (const raw of text.split('\n')) {
        const lineStart = offset;
        const lineEnd = offset + raw.length;
        const { columns: indent, rest: line } = splitIndent(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
        // Three or more of the same mark are a rule, which would otherwise read as an item.
        const rule = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
        const marker = fence !== null || rule ? null : /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]{1,4}(?![ \t])|(?=[ \t]|$))/.exec(line);

        offset = lineEnd + 1;

        // A line that goes on with a paragraph may be indented less than its item.
        while (fence === null && line !== '' && (!afterParagraph || marker !== null) && items.length > 0 && indent < items.at(-1)!) {
            items.pop();
        }

        const columns = indent - (items.at(-1) ?? 0);
        const opens = columns < 4 ? marker : null;
        const rest = opens === null ? line : line.slice(opens[0].length);

        if (opens !== null) {
            items.push(indent + opens[0].length);
        }

        if (fence !== null) {
            const closing = columns < 4 ? /^(`+|~+)[ \t]*$/.exec(rest) : null;

            if (closing !== null && closing[1][0] === fence.char && closing[1].length >= fence.length) {
                ranges.push([fence.start, lineEnd]);
                fence = null;
            }

            continue;
        }

        if (rest.trim() === '') {
            afterParagraph = false;

            continue;
        }

        if (columns >= 4) {
            if (!afterParagraph) {
                ranges.push([lineStart, lineEnd]);
            }

            continue;
        }

        const opening = /^(`{3,}|~{3,})(.*)$/.exec(rest);

        if (opening !== null && !(opening[1][0] === '`' && opening[2].includes('`'))) {
            fence = { char: opening[1][0], length: opening[1].length, start: lineStart };
            afterParagraph = false;

            continue;
        }

        afterParagraph = true;
    }

    if (fence !== null) {
        ranges.push([fence.start, text.length]);
    }

    return ranges;
}

/* The inline code spans of a stretch of text: a run of backticks up to the next run of the same length. */
function inlineRanges(text: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    let index = 0;

    while (index < text.length) {
        if (text[index] !== '`') {
            index++;

            continue;
        }

        let end = index;

        while (text[end] === '`') {
            end++;
        }

        const length = end - index;
        const closing = findBacktickRun(text, end, length);

        if (closing === -1) {
            index = end;

            continue;
        }

        ranges.push([index, closing + length]);
        index = closing + length;
    }

    return ranges;
}

function findBacktickRun(text: string, from: number, length: number): number {
    let index = text.indexOf('`', from);

    while (index >= 0) {
        let end = index;

        while (text[end] === '`') {
            end++;
        }

        if (end - index === length) {
            return index;
        }

        index = text.indexOf('`', end);
    }

    return -1;
}

/*
 * Every `$name` in the text that names one of the skills and stands as a token of its own: after the
 * start, whitespace, an opening bracket or quote or the `*` of bold text, before the end, whitespace or
 * punctuation that cannot continue a name, and outside code. The longest name wins where two share a start.
 */
function skillTokens(text: string, skills: string[]): Array<{ index: number; name: string }> {
    const code = codeRanges(text);
    const tokens: Array<{ index: number; name: string }> = [];

    for (const name of [...new Set(skills)].sort((a, b) => b.length - a.length)) {
        const token = `$${name}`;
        let index = text.indexOf(token, 0);

        while (index >= 0) {
            const inCode = code.some(([start, end]) => index >= start && index < end);

            if (!inCode && isTokenStart(text[index - 1]) && isTokenEnd(text[index + token.length]) && !tokens.some((other) => other.index === index)) {
                tokens.push({ index, name });
            }

            index = text.indexOf(token, index + 1);
        }
    }

    return tokens.sort((a, b) => a.index - b.index);
}

export function lastSkillToken(text: string, skills: string[]): { index: number; name: string } | null {
    return skillTokens(text, skills).at(-1) ?? null;
}

/*
 * The text blocks a prompt with skills becomes. Claude Code expands a skill only from a text block
 * that starts with `/name` and is the last one in the message (verified against 2.1.267 with a
 * skill that writes a marker file). A prompt that opens with the skill is that block whole, the rest
 * its arguments. Anywhere else the words after it may be an instruction rather than arguments, and a
 * model reading the text before it as a message of its own took it as cut off, so the prompt stays
 * whole in front, every `$x` written as `/x`, and the invocation is the bare `/name`.
 */
export function splitSkillPrompt(text: string, skills: string[]): { lead: string; invocation: string | null } {
    const last = lastSkillToken(text, skills);

    if (last === null) {
        return { lead: text, invocation: null };
    }

    if (text.slice(0, last.index).trim() === '') {
        const rest = text.slice(last.index + last.name.length + 1).replace(/^[ \t]+/, '');

        return { lead: '', invocation: rest === '' ? `/${last.name}` : `/${last.name} ${rest}` };
    }

    let lead = '';
    let from = 0;

    for (const token of skillTokens(text, skills)) {
        lead += `${text.slice(from, token.index)}/${token.name}`;
        from = token.index + token.name.length + 1;
    }

    lead += text.slice(from);

    // Leading blank lines go, the indentation of the first line stays: four spaces there make it code.
    return { lead: lead.replace(/^(?:[ \t]*\n)+/, '').trimEnd(), invocation: `/${last.name}` };
}

/*
 * The list that tells a model which attachment a label in the text names. A kind is labeled only
 * when the text names one of it, so a message without a label reads as it always did. ACP sends one
 * block per attachment and needs a path only for files sent as links: a picture or a file that went
 * as a block of its own is named by the place of that block instead. Claude Code gets the path of a
 * picture beside its block (`inlined`), since the agent may have to edit or copy the file.
 */
export function attachmentNote(
    attachments: ChatAttachment[],
    text: string,
    acpBlocks?: readonly { type: string }[],
    inlined?: ReadonlyMap<ChatAttachment, unknown>
): string {
    const named = attachmentTokenRanges(text, { images: numberedImages(attachments).length, files: numberedFiles(attachments).length });
    const labeled: Record<ChatAttachmentKind, boolean> = {
        image: named.some((range) => range.kind === 'image'),
        file: named.some((range) => range.kind === 'file')
    };
    const numbers: Record<ChatAttachmentKind, number> = { image: 0, file: 0 };
    const lines: string[] = [];
    let imageBlock = 0;
    let resourceBlock = 0;

    for (const [index, attachment] of attachments.entries()) {
        const kind: ChatAttachmentKind = isChatImage(attachment) ? 'image' : 'file';
        const n = ++numbers[kind];
        const label = labeled[kind] ? `${kind === 'image' ? imageToken(n) : fileToken(n)} ` : '';
        const block = acpBlocks?.[index];

        // A picture sent as a link (for example HEIC) counts for the label but has no image block.
        if (block?.type === 'image') {
            imageBlock++;

            if (label !== '') {
                lines.push(`- ${label}= image block ${imageBlock}`);
            }

            continue;
        }

        // A file embedded whole has no path the agent needs; its label points at the block it went as.
        if (block?.type === 'resource') {
            resourceBlock++;

            if (label !== '') {
                lines.push(`- ${label}= resource block ${resourceBlock}`);
            }

            continue;
        }

        const place = label !== '' && inlined?.has(attachment) ? `= image block ${++imageBlock}, ` : '';
        // A file name must not be able to start another line in the list of labels.
        const name = labeled.image || labeled.file ? attachment.name.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ') : attachment.name;
        lines.push(`- ${label}${place}${attachment.path} (${name})`);
    }

    return lines.length === 0 ? '' : `Attached files:\n${lines.join('\n')}`;
}

/*
 * The pictures Claude can look at, as blocks. A picture it only got by path is one it may describe
 * without opening. The CLI scales a large one down and leaves out one it cannot decode (checked
 * against claude 2.1.354), so only a type it does not take and an unreadable file go by path.
 */
function inlineImages(attachments: ChatAttachment[]): Map<ChatAttachment, ImageBlock> {
    const blocks = new Map<ChatAttachment, ImageBlock>();
    let budget = INLINE_IMAGE_BYTES;

    for (const attachment of attachments) {
        const mime = attachmentImageMime(attachment);

        if (mime === null || attachment.size > budget) {
            continue;
        }

        try {
            const bytes = readFileSync(attachment.path);

            budget -= bytes.length;
            blocks.set(attachment, { type: 'image', source: { type: 'base64', media_type: mime, data: bytes.toString('base64') } });
        } catch {
            // The note still names the path, and the agent says itself that the file is gone.
        }
    }

    return blocks;
}

/*
 * The `user` frame the CLI reads on stdin. The message body is the Anthropic API shape: a content
 * array the CLI passes through (checked against claude 2.1.354). Pictures go first, since the CLI
 * takes a command and the invocation of a skill only from the last block, and every attachment is
 * named by path in the leading text.
 */
export function buildUserMessage({ text, attachments = [], prefix = '', skills = [], promptId }: UserMessageInput): Record<string, unknown> {
    const images = inlineImages(attachments);
    const content: unknown[] = [...images.values()];
    const { lead, invocation } = splitSkillPrompt(text, skills);
    const note = attachmentNote(attachments, text, undefined, images);
    // The prefix must be the first text the model reads, so it joins the leading block.
    const prompt = [`${prefix}${lead}`.trimEnd(), note].filter((part) => part.trim() !== '').join('\n\n');

    if (prompt !== '') {
        content.push({ type: 'text', text: prompt });
    }

    if (invocation !== null) {
        content.push({ type: 'text', text: invocation });
    }

    return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '', ...(promptId ? { uuid: promptId } : {}) };
}
