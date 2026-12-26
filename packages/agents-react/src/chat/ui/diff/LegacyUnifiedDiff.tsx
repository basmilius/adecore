import type { ChatFileChange } from '@adecore/agent-contracts';
import { ScrollArea } from '@adecore/ui';
import { FileDiff, PatchDiff } from '@pierre/diffs/react';
import clsx from 'clsx';
import { useHostCodeMode } from '../../../host/host-hooks';
import { useDiffTheme } from '../diff-theme';
import { fullFileDiff } from '../full-diff';
import type { UnifiedDiffProps } from './diff-props';
import { LegacyDiffPool } from './LegacyDiffPool';
import { useReviewSettled } from './review-settle';

/*
 * A patch the CLI reported itself. The renderer needs a file header, which a CLI that only sends hunks
 * gets from the path we know; a diff without hunks is shown as its own lines, so nothing is swallowed.
 */
function asPatch(change: ChatFileChange): string | null {
    if (!/^@@/m.test(change.diff)) {
        return null;
    }

    // Inside a hunk, `+++ ` is an added line that starts with `++ `.
    if (/^\+\+\+ /m.test(change.diff.split(/^@@/m, 1)[0]!)) {
        return change.diff;
    }

    const from = change.kind === 'add' ? '/dev/null' : `a/${change.path}`;
    const to = change.kind === 'delete' ? '/dev/null' : `b/${change.path}`;

    return `--- ${from}\n+++ ${to}\n${change.diff}`;
}

/* Lets a diff with a view of its own run to its bottom, so a short one's scrollbar sits there and not under its last line. */
const FILL_CSS = `
:host { display: flex; flex-direction: column; flex-grow: 1; }
pre { flex-grow: 1; align-content: start; }
pre[data-diff-type="single"] { display: flex; flex-direction: column; }
pre[data-diff-type="split"][data-overflow="scroll"]:not([data-dehydrated]) { align-content: stretch; }
pre > [data-code] { flex-grow: 1; align-self: stretch; align-content: start; }
`;

function lineClass(line: string): string {
    if (line.startsWith('+')) {
        return 'text-chat-added';
    }

    if (line.startsWith('-')) {
        return 'text-chat-removed';
    }

    return 'text-text-muted';
}

export default function LegacyUnifiedDiff({ change, overflow = 'wrap', diffStyle = 'unified', fill = false, contents, maxHeight }: UnifiedDiffProps) {
    useReviewSettled();
    const resolved = useHostCodeMode();
    const theme = useDiffTheme();
    const patch = asPatch(change);
    const oldText = contents?.old;
    const newText = contents?.new;
    const full = patch === null || oldText === undefined || newText === undefined ? null : fullFileDiff(patch, change.path, { old: oldText, new: newText });
    const unfolds = full !== null;

    const options = {
        theme,
        themeType: resolved,
        disableFileHeader: true,
        diffStyle,
        overflow,
        hunkSeparators: unfolds ? ('line-info' as const) : ('simple' as const),
        unsafeCSS: fill ? FILL_CSS : undefined
    };

    if (patch === null) {
        return (
            <ScrollArea
                axis="both"
                render={<pre />}
                viewportClassName="max-h-64 px-3 py-2 font-mono text-code select-text"
                style={fill ? undefined : { maxHeight }}
            >
                {change.diff
                    .replace(/\n$/, '')
                    .split('\n')
                    .map((line, index) => (
                        <div key={index} className={clsx(lineClass(line), 'whitespace-pre-wrap')}>
                            {line}
                        </div>
                    ))}
            </ScrollArea>
        );
    }

    const body = (
        <LegacyDiffPool>{full === null ? <PatchDiff patch={patch} options={options} /> : <FileDiff fileDiff={full} options={options} />}</LegacyDiffPool>
    );

    if (fill || maxHeight === undefined) {
        return <div className={clsx('chat-diff select-text', fill && 'flex grow flex-col')}>{body}</div>;
    }

    return (
        <ScrollArea axis="both" className="chat-diff select-text" style={{ maxHeight }}>
            {body}
        </ScrollArea>
    );
}
