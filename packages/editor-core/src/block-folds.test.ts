import { describe, expect, it } from 'bun:test';
import { DocumentModel } from './document.ts';

function folds(text: string, language: string) {
    return new DocumentModel(text).getFoldingRanges({ language }).map((range) => [range.kind, range.role ?? null, range.startLine, range.endLine]);
}

describe('Markdown folds', () => {
    it('folds front matter, code fences and tables', () => {
        const text = '---\ntitle: a\n---\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\ntext';

        expect(folds(text, 'markdown')).toEqual([
            ['block', 'front-matter', 0, 2],
            ['block', 'code-fence', 4, 6],
            ['block', 'table', 8, 10]
        ]);
    });

    it('folds the section under a heading up to the next heading of its level or above', () => {
        const text = '# One\n\nintro\n\n## Two\n\nbody\n\n### Three\n\ndeep\n\n## Four\n\nlast\n';

        expect(folds(text, 'markdown')).toEqual([
            ['section', null, 0, 14],
            ['section', null, 4, 10],
            ['section', null, 8, 10],
            ['section', null, 12, 14]
        ]);
    });

    it('does not read what a fence holds as a heading, and leaves an unclosed fence alone', () => {
        expect(folds('```\n# not a heading\ntext\n```', 'markdown')).toEqual([['block', 'code-fence', 0, 3]]);
        expect(folds('```\nopen\nforever', 'markdown')).toEqual([]);
    });

    it('reads a line that opens with inline code as text', () => {
        expect(folds('```npm i``` installs\n\n# Head\n\ntext\n\n```ts\na();\n```', 'markdown')).toEqual([
            ['section', null, 2, 8],
            ['block', 'code-fence', 6, 8]
        ]);
    });

    it('closes a fence only on a line of the same character', () => {
        expect(folds('````\n```\ninside\n```\n````', 'markdown')).toEqual([['block', 'code-fence', 0, 4]]);
    });
});

describe('PHP folds', () => {
    it('folds a heredoc and a nowdoc up to their closing line', () => {
        const text = "<?php\n$a = <<<EOT\n    one\n    two\nEOT;\n$b = <<<'RAW'\n    x\n    y\nRAW;\n";

        expect(folds(text, 'php')).toEqual([
            ['block', 'heredoc', 1, 4],
            ['block', 'heredoc', 5, 8]
        ]);
    });

    it('folds a PHP block between markup, and not the one that opens the file', () => {
        const text = '<?php\nrun();\n?>\n<ul>\n<?php foreach ($a as $b):\n    echo $b;\n?>\n</ul>';
        expect(folds(text, 'php')).toEqual([['block', 'php-tag', 4, 6]]);
    });

    it('folds a block that opens on the line that closes the one before it', () => {
        const text = '<p>\n<?php if ($a):\n    run();\n?> <b> <?php\n    run();\n    stop();\n?>\n</p>';

        expect(folds(text, 'php')).toEqual([
            ['block', 'php-tag', 1, 3],
            ['block', 'php-tag', 3, 6]
        ]);
    });

    it('folds a block with a heredoc on the lines of its tags', () => {
        const text = '<p>\n<?php $a = <<<EOT\n    one\nEOT;\nrun();\n?>\n<?php $b = <<<EOT\n    two\nEOT; ?>\n</p>';

        expect(folds(text, 'php')).toEqual([
            ['block', 'php-tag', 1, 5],
            ['block', 'heredoc', 1, 3],
            ['block', 'heredoc', 6, 8]
        ]);
    });

    it('leaves a one-line tag alone', () => {
        expect(folds('<p><?= $a ?></p>\n<p>b</p>', 'php')).toEqual([]);
    });
});
