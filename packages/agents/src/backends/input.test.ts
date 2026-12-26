import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserMessage, lastSkillToken, splitSkillPrompt } from './input.ts';

const png = { id: 'a1', name: 'shot.png', mime: 'image/png', size: 12, path: '/home/x/.ruimte/attachments/chat-1/a1.png' };

describe('buildUserMessage', () => {
    test('text alone is one text block in a user frame', () => {
        expect(buildUserMessage({ text: 'hello' })).toEqual({
            type: 'user',
            message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
            parent_tool_use_id: null,
            session_id: ''
        });
    });

    test('the prefix goes in front of the text, inside the same block', () => {
        const frame = buildUserMessage({ text: 'plan it', prefix: 'ultrathink\n\n' });
        expect((frame.message as { content: Array<{ text: string }> }).content[0]!.text).toBe('ultrathink\n\nplan it');
    });

    test('attachments are named by path under the text, since the CLI reads a file itself', () => {
        const frame = buildUserMessage({ text: 'what is this', attachments: [png] });

        expect((frame.message as { content: unknown[] }).content).toEqual([
            { type: 'text', text: 'what is this\n\nAttached files:\n- /home/x/.ruimte/attachments/chat-1/a1.png (shot.png)' }
        ]);
    });

    test('an attachment without text carries the note alone', () => {
        const frame = buildUserMessage({ text: '  ', attachments: [png] });

        expect((frame.message as { content: Array<{ text: string }> }).content).toEqual([
            { type: 'text', text: 'Attached files:\n- /home/x/.ruimte/attachments/chat-1/a1.png (shot.png)' }
        ] as never);
    });

    test('a valid label numbers every image path in attachment order, keeping file names on one line', () => {
        const text = 'Compare [Image #2] to [Image #1] and [Image #2]';
        const attachments = [
            { ...png, name: 'shot\r\n1.png' },
            { ...png, id: 'pdf', name: 'spec\u2028file.pdf', mime: 'application/pdf', path: '/spec.pdf' },
            { ...png, id: 'b', path: '/b.png' },
            { ...png, id: 'c', path: '/c.png' }
        ];

        expect(buildUserMessage({ text, attachments }).message).toEqual({
            role: 'user',
            content: [
                {
                    type: 'text',
                    text: `${text}\n\nAttached files:\n- [Image #1] ${png.path} (shot 1.png)\n- /spec.pdf (spec file.pdf)\n- [Image #2] /b.png (shot.png)\n- [Image #3] /c.png (shot.png)`
                }
            ]
        });
    });

    test('a valid file label numbers every path that is no picture, and leaves the pictures as they were', () => {
        const text = 'Summarize [File #2] and skip [File #3]';
        const attachments = [
            { ...png, id: 'pdf', name: 'spec\r\nfile.pdf', mime: 'application/pdf', path: '/spec.pdf' },
            { ...png, name: 'shot\u20281.png' },
            { ...png, id: 'txt', name: 'notes.txt', mime: 'text/plain', path: '/notes.txt' }
        ];

        expect(buildUserMessage({ text, attachments }).message).toEqual({
            role: 'user',
            content: [
                {
                    type: 'text',
                    text: `${text}\n\nAttached files:\n- [File #1] /spec.pdf (spec file.pdf)\n- ${png.path} (shot 1.png)\n- [File #2] /notes.txt (notes.txt)`
                }
            ]
        });
    });

    test('labels of both kinds number each kind apart, in attachment order', () => {
        const text = 'Put [Image #1] into [File #1], like [File #2]';
        const attachments = [
            { ...png, id: 'docx', name: 'plan.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', path: '/plan.docx' },
            png,
            { ...png, id: 'bin', name: 'data', mime: '', path: '/data' },
            { ...png, id: 'svg', name: 'logo.svg', mime: 'image/svg+xml', path: '/logo.svg' }
        ];

        expect((buildUserMessage({ text, attachments }).message as { content: Array<{ text: string }> }).content[0]!.text).toBe(
            `${text}\n\nAttached files:\n- [File #1] /plan.docx (plan.docx)\n- [Image #1] ${png.path} (shot.png)\n- [File #2] /data (data)\n- [Image #2] /logo.svg (logo.svg)`
        );
    });

    test('a label in a quote or in code numbers the note too, since it names the same file', () => {
        const pdf = { ...png, id: 'pdf', name: 'spec\n1.pdf', mime: 'application/pdf', path: '/spec.pdf' };
        const text = '> [File #1]\n`[File #1]`';

        expect((buildUserMessage({ text, attachments: [pdf] }).message as { content: Array<{ text: string }> }).content[0]!.text).toBe(
            `${text}\n\nAttached files:\n- [File #1] /spec.pdf (spec 1.pdf)`
        );
    });

    test('an escaped label, a number too high and a file label beside pictures alone leave the original note intact', () => {
        const pdf = { ...png, id: 'pdf', name: 'spec\n1.pdf', mime: 'application/pdf', path: '/spec.pdf' };
        const text = '\\[File #1] and [File #2]';

        expect((buildUserMessage({ text, attachments: [pdf] }).message as { content: Array<{ text: string }> }).content[0]!.text).toBe(
            `${text}\n\nAttached files:\n- /spec.pdf (spec\n1.pdf)`
        );
        expect((buildUserMessage({ text: 'see [File #1]', attachments: [png] }).message as { content: Array<{ text: string }> }).content[0]!.text).toBe(
            `see [File #1]\n\nAttached files:\n- ${png.path} (shot.png)`
        );
    });

    test('a label in the prefix and an out-of-range number leave the original note intact', () => {
        const text = 'see \\[Image #1] and [Image #2]';
        const prefix = 'Earlier [Image #1]\n\n';
        const frame = buildUserMessage({ text, prefix, attachments: [{ ...png, name: 'shot\n1.png' }] });
        expect(frame.message).toEqual({
            role: 'user',
            content: [{ type: 'text', text: `${prefix}${text}\n\nAttached files:\n- ${png.path} (shot\n1.png)` }]
        });
    });
});

describe('pictures Claude can look at', () => {
    let folder = '';
    const bytes = Buffer.from('picture');
    const block = (mime: string) => ({ type: 'image', source: { type: 'base64', media_type: mime, data: bytes.toString('base64') } });
    const picture = (name: string, mime: string, size = bytes.length) => ({ id: name, name, mime, size, path: join(folder, name) });

    beforeAll(async () => {
        folder = await mkdtemp(join(tmpdir(), 'adecore-input-'));
        await Promise.all(['a.png', 'b.jpg', 'c.heic'].map((name) => writeFile(join(folder, name), bytes)));
    });

    afterAll(() => rm(folder, { recursive: true, force: true }));

    test('go in front of the text as blocks, and keep their path', () => {
        const attachments = [picture('a.png', 'image/png'), picture('b.jpg', 'image/jpeg')];

        expect(buildUserMessage({ text: 'compare', attachments }).message).toEqual({
            role: 'user',
            content: [
                block('image/png'),
                block('image/jpeg'),
                { type: 'text', text: `compare\n\nAttached files:\n- ${join(folder, 'a.png')} (a.png)\n- ${join(folder, 'b.jpg')} (b.jpg)` }
            ]
        });
    });

    test('a label says which block it means, also beside a picture that goes by path alone', () => {
        const attachments = [picture('c.heic', 'image/heic'), picture('a.png', 'image/png')];

        expect(buildUserMessage({ text: 'like [Image #2]', attachments }).message).toEqual({
            role: 'user',
            content: [
                block('image/png'),
                {
                    type: 'text',
                    text: `like [Image #2]\n\nAttached files:\n- [Image #1] ${join(folder, 'c.heic')} (c.heic)\n- [Image #2] = image block 1, ${join(folder, 'a.png')} (a.png)`
                }
            ]
        });
    });

    test('a picture past the budget of the message and one that is gone go by path alone', () => {
        const attachments = [picture('a.png', 'image/png', 33 * 1024 * 1024), picture('gone.png', 'image/png')];

        expect((buildUserMessage({ text: 'look', attachments }).message as { content: unknown[] }).content).toEqual([
            { type: 'text', text: `look\n\nAttached files:\n- ${join(folder, 'a.png')} (a.png)\n- ${join(folder, 'gone.png')} (gone.png)` }
        ]);
    });

    test('the invocation of a skill stays the last block', () => {
        const frame = buildUserMessage({ text: '$review it', skills: ['review'], attachments: [picture('a.png', 'image/png')] });

        expect((frame.message as { content: unknown[] }).content).toEqual([
            block('image/png'),
            { type: 'text', text: `Attached files:\n- ${join(folder, 'a.png')} (a.png)` },
            { type: 'text', text: '/review it' }
        ]);
    });
});

describe('skill dispatch', () => {
    test('a label in the skill arguments names the path in front of the invocation', () => {
        const frame = buildUserMessage({ text: '$review [Image #1]', skills: ['review'], attachments: [png] });

        expect(frame.message).toEqual({
            role: 'user',
            content: [
                { type: 'text', text: `Attached files:\n- [Image #1] ${png.path} (shot.png)` },
                { type: 'text', text: '/review [Image #1]' }
            ]
        });
    });

    test('a file label in the skill arguments names the path in front of the invocation', () => {
        const pdf = { ...png, id: 'pdf', name: 'spec.pdf', mime: 'application/pdf', path: '/spec.pdf' };
        const frame = buildUserMessage({ text: '$review [File #1]', skills: ['review'], attachments: [pdf] });

        expect(frame.message).toEqual({
            role: 'user',
            content: [
                { type: 'text', text: 'Attached files:\n- [File #1] /spec.pdf (spec.pdf)' },
                { type: 'text', text: '/review [File #1]' }
            ]
        });
    });

    test('a prompt that opens with a skill invokes it with the rest as arguments', () => {
        const frame = buildUserMessage({ text: '$unslop the notes', skills: ['unslop'] });
        expect((frame.message as { content: unknown[] }).content).toEqual([{ type: 'text', text: '/unslop the notes' }]);
    });

    test('a skill inside a sentence keeps the sentence whole and invokes the bare skill last', () => {
        const frame = buildUserMessage({ text: 'look at the notes and $unslop them', skills: ['unslop'] });

        expect((frame.message as { content: unknown[] }).content).toEqual([
            { type: 'text', text: 'look at the notes and /unslop them' },
            { type: 'text', text: '/unslop' }
        ]);
    });

    test('a message that is only the skill carries one block', () => {
        const frame = buildUserMessage({ text: '$unslop', skills: ['unslop'] });
        expect((frame.message as { content: unknown[] }).content).toEqual([{ type: 'text', text: '/unslop' }]);
    });

    test('only the last skill is invoked; every skill becomes a slash name in the leading block', () => {
        const frame = buildUserMessage({ text: 'run $lint first, then $unslop it', skills: ['unslop', 'lint'] });

        expect((frame.message as { content: unknown[] }).content).toEqual([
            { type: 'text', text: 'run /lint first, then /unslop it' },
            { type: 'text', text: '/unslop' }
        ]);
    });

    test('the attachment note stays in the leading block, so the invocation is still last', () => {
        const frame = buildUserMessage({ text: 'see $unslop', skills: ['unslop'], attachments: [png] });
        const blocks = (frame.message as { content: Array<{ text: string }> }).content;
        expect(blocks).toHaveLength(2);
        expect(blocks[0]!.text).toBe('see /unslop\n\nAttached files:\n- /home/x/.ruimte/attachments/chat-1/a1.png (shot.png)');
        expect(blocks[1]!.text).toBe('/unslop');
    });

    test('the prefix stays the first thing the model reads', () => {
        const frame = buildUserMessage({ text: '$unslop it', skills: ['unslop'], prefix: 'ultrathink\n\n' });

        expect((frame.message as { content: unknown[] }).content).toEqual([
            { type: 'text', text: 'ultrathink' },
            { type: 'text', text: '/unslop it' }
        ]);
    });

    test('a dollar word that is not a known skill stays text', () => {
        const frame = buildUserMessage({ text: 'it costs $20 and $unknown', skills: ['unslop'] });
        expect((frame.message as { content: unknown[] }).content).toEqual([{ type: 'text', text: 'it costs $20 and $unknown' }]);
    });
});

describe('splitSkillPrompt', () => {
    test('a name that prefixes another is not mistaken for it', () => {
        expect(splitSkillPrompt('use $release-notes now', ['release', 'release-notes'])).toEqual({
            lead: 'use /release-notes now',
            invocation: '/release-notes'
        });
    });

    test('text without a skill token is left alone', () => {
        expect(splitSkillPrompt('nothing here', ['unslop'])).toEqual({ lead: 'nothing here', invocation: null });
    });
});

describe('a skill reference inside a longer prompt', () => {
    test('a `$name` that continues a word is text, so a shell variable survives as written', () => {
        const text = 'Use $review; preserve the shell variable `prefix$review` exactly.';

        expect(splitSkillPrompt(text, ['review'])).toEqual({
            lead: 'Use /review; preserve the shell variable `prefix$review` exactly.',
            invocation: '/review'
        });
        expect(splitSkillPrompt('keep prefix$review and $reviewer', ['review'])).toEqual({ lead: 'keep prefix$review and $reviewer', invocation: null });
    });

    test('a skill at the start, after a newline and before a comma is its own token', () => {
        expect(splitSkillPrompt('$review, then stop', ['review'])).toEqual({ lead: '', invocation: '/review , then stop' });
        expect(splitSkillPrompt('first line\n$review\nlast', ['review'])).toEqual({ lead: 'first line\n/review\nlast', invocation: '/review' });
        expect(splitSkillPrompt('run $lint, then $review.', ['lint', 'review'])).toEqual({ lead: 'run /lint, then /review.', invocation: '/review' });
    });

    test('a skill in brackets or quotes is its own token', () => {
        expect(splitSkillPrompt('use ($review) or "$lint"', ['review', 'lint'])).toEqual({ lead: 'use (/review) or "/lint"', invocation: '/lint' });
        expect(splitSkillPrompt('**$review** the diff', ['review'])).toEqual({ lead: '**/review** the diff', invocation: '/review' });
    });

    test('a skill inside inline code or a fenced block is text, and never the invocation', () => {
        expect(splitSkillPrompt('Echo `$review` and use $lint', ['review', 'lint'])).toEqual({ lead: 'Echo `$review` and use /lint', invocation: '/lint' });
        expect(splitSkillPrompt('Use $lint.\n\n```sh\necho $review\n```\nDone', ['review', 'lint'])).toEqual({
            lead: 'Use /lint.\n\n```sh\necho $review\n```\nDone',
            invocation: '/lint'
        });
        expect(splitSkillPrompt('Run `echo $review` please', ['review'])).toEqual({ lead: 'Run `echo $review` please', invocation: null });
    });

    test('an unclosed fence runs to the end of the text', () => {
        expect(splitSkillPrompt('Use $lint\n```\n$review', ['review', 'lint'])).toEqual({ lead: 'Use /lint\n```\n$review', invocation: '/lint' });
    });
});

describe('code in a prompt follows CommonMark', () => {
    const skills = ['lint', 'review', 'also'];

    test('a tilde fence is code', () => {
        expect(splitSkillPrompt('Use $lint.\n~~~sh\necho $review\n~~~\nDone', skills)).toEqual({
            lead: 'Use /lint.\n~~~sh\necho $review\n~~~\nDone',
            invocation: '/lint'
        });
    });

    test('a closing fence at least as long as the opening one closes it, a shorter one does not', () => {
        expect(splitSkillPrompt('Use $lint\n````\n```\n$review\n````\nDone', skills)).toEqual({
            lead: 'Use /lint\n````\n```\n$review\n````\nDone',
            invocation: '/lint'
        });
        expect(splitSkillPrompt('Use $lint\n```\n$review\n`````\nthen $also', skills)).toEqual({
            lead: 'Use /lint\n```\n$review\n`````\nthen /also',
            invocation: '/also'
        });
    });

    test('a fence may be indented up to three spaces, closing fence too', () => {
        for (const indent of [' ', '  ', '   ']) {
            expect(splitSkillPrompt(`Use $lint\n${indent}~~~\n$review\n${indent}~~~\nDone`, skills)).toEqual({
                lead: `Use /lint\n${indent}~~~\n$review\n${indent}~~~\nDone`,
                invocation: '/lint'
            });
        }

        expect(splitSkillPrompt('Use $lint\n```\n$review\n   ```\nthen $also', skills).invocation).toBe('/also');
    });

    test('four spaces make a fence line text, and it neither opens nor closes a fence', () => {
        expect(splitSkillPrompt('Use $lint\n    ```\n$review', skills)).toEqual({
            lead: 'Use /lint\n    ```\n/review',
            invocation: '/review'
        });
        expect(splitSkillPrompt('Use $lint\n```\n$review\n    ```\n$also', skills).invocation).toBe('/lint');
    });

    test('a fence closed by the other character stays open', () => {
        expect(splitSkillPrompt('Use $lint\n~~~\n$review\n```\n$also', skills)).toEqual({
            lead: 'Use /lint\n~~~\n$review\n```\n$also',
            invocation: '/lint'
        });
        expect(splitSkillPrompt('Use $lint\n```\n$review\n~~~\n$also', skills).invocation).toBe('/lint');
    });

    test('anything after a closing fence but spaces keeps it open', () => {
        expect(splitSkillPrompt('Use $lint\n```\n$review\n``` x\n$also', skills).invocation).toBe('/lint');
        expect(splitSkillPrompt('Use $lint\n```\n$review\n```  \nthen $also', skills).invocation).toBe('/also');
    });

    test('an unclosed tilde fence runs to the end of the text', () => {
        expect(splitSkillPrompt('Use $lint\n~~~\n$review', skills)).toEqual({ lead: 'Use /lint\n~~~\n$review', invocation: '/lint' });
    });

    test('a backtick fence whose info string holds a backtick is no fence', () => {
        expect(splitSkillPrompt('Use $lint\n```a`b\n$review', skills)).toEqual({ lead: 'Use /lint\n```a`b\n/review', invocation: '/review' });
        expect(splitSkillPrompt('Use $lint\n~~~a`b\n$review\n~~~\nDone', skills).invocation).toBe('/lint');
    });

    test('an indented code block after a blank line or at the start is code', () => {
        expect(splitSkillPrompt('Use $lint\n\n    echo $review\n\nDone', skills)).toEqual({
            lead: 'Use /lint\n\n    echo $review\n\nDone',
            invocation: '/lint'
        });
        expect(splitSkillPrompt('Use $lint\n\n\techo $review\n\tmore $also', skills).invocation).toBe('/lint');
        expect(splitSkillPrompt('    echo $review\n\nUse $lint', skills)).toEqual({
            lead: '    echo $review\n\nUse /lint',
            invocation: '/lint'
        });
    });

    test('an indented line that continues a paragraph is text', () => {
        expect(splitSkillPrompt('Use $lint\n    then $review', skills)).toEqual({
            lead: 'Use /lint\n    then /review',
            invocation: '/review'
        });
    });

    test('text after a closed fence is read as text again', () => {
        expect(splitSkillPrompt('Use $lint\n~~~\n$review\n~~~\nthen $also', skills)).toEqual({
            lead: 'Use /lint\n~~~\n$review\n~~~\nthen /also',
            invocation: '/also'
        });
    });

    test('the invocation is the last token outside code', () => {
        const text = 'Run $lint, then $review.\n~~~\n$also\n~~~\n\n    $also';

        expect(lastSkillToken(text, skills)).toEqual({ index: text.indexOf('$review'), name: 'review' });
        expect(splitSkillPrompt(text, skills).invocation).toBe('/review');
    });

    test('a backtick left open ends with its paragraph, and hides no skill in a later one', () => {
        for (const blank of ['\n\n', '\r\n  \r\n']) {
            expect(splitSkillPrompt(`The \` key does nothing.${blank}Use $review on \`main\` please`, skills)).toEqual({
                lead: `The \` key does nothing.${blank}Use /review on \`main\` please`,
                invocation: '/review'
            });
        }

        expect(splitSkillPrompt('A span `over\n$review` lines', skills).invocation).toBeNull();
    });

    test('a list item sets where its paragraphs and its code start', () => {
        for (const text of ['- step one\n\n    then use $review', '10. step one\n\n    then use $review', '- step\n  - deeper\n\n    then use $review']) {
            expect(splitSkillPrompt(text, skills).invocation).toBe('/review');
        }

        for (const text of [
            '- step one\n\n      echo $review',
            '- step one\n\nDone.\n\n    echo $review',
            '- ```sh\n\n  echo $review\n  ```',
            '- step one\n    ```sh\n\n    echo $review\n    ```',
            '* * *\n\n    echo $review'
        ]) {
            expect(splitSkillPrompt(text, skills)).toEqual({ lead: text, invocation: null });
        }
    });

    test('an inline span closed by the same number of backticks is code', () => {
        expect(splitSkillPrompt('Use $lint and ``echo `$review` ``', skills)).toEqual({ lead: 'Use /lint and ``echo `$review` ``', invocation: '/lint' });
    });
});
