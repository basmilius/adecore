import type { ChatCheckpointDiff, ChatCheckpointFile, ChatFileChange, ChatToolItem } from '@adecore/agent-contracts';
import { Icon, LazyBoundary, lazyNamed, MiddleTruncate } from '@adecore/ui';
import clsx from 'clsx';
import i18next from 'i18next';
import { ChevronRight, FileText } from 'lucide-react';
import { useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type { BaseMoved } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { useChatActions } from '../../actions';
import { fileChanges, unifiedChanges, type FileChange } from '../../logic/tools';
import { useTimelineFlash } from '../../timeline-flash';
import { ReviewStackView } from '../diff/DiffStack';
import { reviewEntries, type ReviewEntry } from '../diff/review-plan';
import { useReviewStack } from '../diff/use-review-stack';
import { ROW_GUTTER } from '../icons';
import { LineChevron } from './Line';
import { CARD_FRAME, CARD_HEAD, LINE_NAME, LINE_SIDE } from './line-look';
import { useWhole, type Whole } from './use-whole';
import { WholeBar } from './WholeBar';

// A checkpoint opens its renderer only when a file is expanded.
const UnifiedDiff = lazyNamed(() => import('../UnifiedDiff'), 'default');

// The names a closed card still has room for on one line.
const NAMES_SHOWN = 3;

function omittedLabel(reason: 'binary' | 'too-large'): string {
    return reason === 'binary' ? i18next.t('agent-chat:work.omitted.binary') : i18next.t('agent-chat:work.omitted.tooLarge');
}

/* How many lines came and went; green and red are what a diff is drawn in, not whether it went well. */
export function LineCounts({ added, removed }: { added: number; removed: number }) {
    return (
        <span className="flex shrink-0 gap-1.5 tabular-nums">
            <span className="text-chat-added">+{added}</span>
            <span className="text-chat-removed">-{removed}</span>
        </span>
    );
}

interface ChangedFileLineProps {
    path: string;
    open: boolean;
    onToggle(): void;
    side: ReactNode;
    children: ReactNode;
}

function ChangedFileLine({ path, open, onToggle, side, children }: ChangedFileLineProps) {
    return (
        <div>
            <button
                type="button"
                className="group/line flex w-full items-center gap-2 px-3 py-0.5 text-left text-xs text-text-muted hover:bg-surface-hover"
                data-file-path={path}
                aria-expanded={open}
                onClick={onToggle}
            >
                <span className={ROW_GUTTER}>
                    <Icon icon={ChevronRight} size={12} className={clsx('text-text-faint transition-transform', open && 'rotate-90')} />
                </span>
                <MiddleTruncate text={path} className="font-mono text-code text-text" />
                <span className="grow" />
                {side}
            </button>
            {open && <div className="mt-0.5 mr-3 mb-1.5 ml-9 overflow-hidden rounded-lg bg-surface-sunken">{children}</div>}
        </div>
    );
}

/* A file without a diff to open: its name, and why. */
function OmittedFileLine({ path, reason }: { path: string; reason: 'binary' | 'too-large' }) {
    return (
        <div className="flex items-center gap-2 px-3 py-0.5 text-xs text-text-muted" data-file-path={path}>
            <span className={ROW_GUTTER} />
            <MiddleTruncate text={path} className="font-mono text-code text-text" />
            <span className="grow" />
            <span className={LINE_SIDE}>{omittedLabel(reason)}</span>
        </div>
    );
}

/* One file of a turn's checkpoint diff: its patch, or the offer of the whole diff where the thread held this one back. */
function CheckpointFileBody({ file, whole }: { file: ChatCheckpointFile; whole: Whole<ChatCheckpointDiff | null> | null }) {
    const { t } = useTranslation('agent-chat');

    if (whole !== null && file.diff === '') {
        return (
            <div className="px-3">
                <WholeBar whole={whole} label={t('work.showFullDiff')} failedLabel={t('work.fullDiffFailed')} />
            </div>
        );
    }

    return (
        <LazyBoundary fallback={<div className="px-3 py-2 text-xs text-text-faint">{t('work.loadingDiff')}</div>}>
            <UnifiedDiff change={file} />
        </LazyBoundary>
    );
}

interface ChangedFilesCardProps {
    /* The files the card lists, whose names it shows while it is closed. */
    paths: readonly string[];
    /* Set when the turn changed more files than the diff holds. */
    truncated?: boolean;
    /* Set when the branch moved during the turn: the count is then what changed in the folder, not only the agent's work. */
    baseMoved?: BaseMoved | undefined;
    counts?: { added: number; removed: number };
    /* A jump from outside the chat that asked for this card; each new one opens it. */
    revealNonce?: number;
    children: ReactNode;
}

/* The frame of a changed files card: a header that folds the list of files away. */
function ChangedFilesCard({ paths, truncated = false, baseMoved, counts, revealNonce = 0, children }: ChangedFilesCardProps) {
    const { t } = useTranslation('agent-chat');
    const [expanded, setExpanded] = useState(false);
    // A jump opens the card, also one that mounted it by scrolling it on screen; the flash is gone by the next visit.
    const [seenReveal, setSeenReveal] = useState(0);

    if (revealNonce > 0 && revealNonce !== seenReveal) {
        setSeenReveal(revealNonce);
        setExpanded(true);
    }

    const names = paths.slice(0, NAMES_SHOWN).map((path) => path.split('/').at(-1));

    return (
        <div className={CARD_FRAME}>
            <button type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
                <span className={ROW_GUTTER}>
                    <Icon icon={FileText} size={12} />
                </span>
                <span className="flex min-w-0 grow items-baseline gap-2">
                    <span className={LINE_NAME}>{t(truncated ? 'work.changedFilesAtLeast' : 'work.changedFiles', { count: paths.length })}</span>
                    {baseMoved !== undefined && <span className="shrink-0 text-status-needs-you">{t('work.branchMoved')}</span>}
                    {!expanded && baseMoved === undefined && <span className="min-w-0 truncate font-mono text-code text-text-faint">{names.join(', ')}</span>}
                </span>
                {counts !== undefined && <LineCounts {...counts} />}
                <LineChevron open={expanded} />
            </button>
            {expanded && (
                <div className="pb-2">
                    {baseMoved !== undefined && (
                        <p className="pr-3 pb-1.5 pl-9 text-xs text-text-muted">
                            {t('work.baseMoved', { from: baseMoved.from.slice(0, 7), to: baseMoved.to.slice(0, 7) })}
                        </p>
                    )}
                    {children}
                </div>
            )}
        </div>
    );
}

interface ChangedFilesRowProps {
    tools: ChatToolItem[];
    diff: ChatCheckpointDiff | null;
    checkpoint: boolean;
    baseMoved?: BaseMoved | undefined;
    chatId: string;
    turnId: string;
    heldBack?: boolean;
}

/*
 * The files a settled turn changed, as a card; each file opens its diff in place. The host's
 * checkpoint diff comes first (the working tree against the tree the turn started from), then the
 * unified diffs the CLI reported, then the before and after of its own edits. A turn that has a
 * checkpoint but no stored diff asks the host for one.
 * A diff the thread keeps only the first files of (`heldBack`) asks for the whole when a person does.
 */
export function ChangedFilesRow({ tools, diff, checkpoint, baseMoved, chatId, turnId, heldBack = false }: ChangedFilesRowProps) {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const [fetched, setFetched] = useState<ChatCheckpointDiff | null>(null);
    const actions = useChatActions();
    const whole = useWhole(heldBack ? () => actions.turnDiff(chatId, turnId) : null);
    const loaded = whole.state.status === 'loaded' ? whole.state.value : null;

    useEffect(() => {
        if (diff !== null || !checkpoint) {
            return;
        }

        let alive = true;

        void actions
            .turnDiff(chatId, turnId)
            .then((answer) => {
                if (alive) {
                    setFetched(answer);
                }
            })
            .catch(() => undefined);

        return () => {
            alive = false;
        };
    }, [actions, chatId, turnId, diff, checkpoint]);

    const checkpointDiff = loaded ?? diff ?? fetched;
    const { keyOf } = useChatScope();
    const flash = useTimelineFlash((s) => s.target);
    const revealNonce = flash !== null && flash.opens && flash.key === keyOf(chatId) && flash.rowId === `files-${turnId}` ? flash.nonce : 0;

    if (checkpointDiff === null || checkpointDiff.files.length === 0) {
        return <ProviderChangedFiles tools={tools} open={open} setOpen={setOpen} revealNonce={revealNonce} />;
    }

    const { files } = checkpointDiff;

    return (
        <ChangedFilesCard
            paths={files.map((file) => file.path)}
            truncated={checkpointDiff.truncated}
            baseMoved={baseMoved}
            counts={{ added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.deleted, 0) }}
            revealNonce={revealNonce}
        >
            {files.map((file) =>
                file.omitted ? (
                    <OmittedFileLine key={file.path} path={file.path} reason={file.omitted} />
                ) : (
                    <ChangedFileLine
                        key={file.path}
                        path={file.path}
                        open={open[file.path] === true}
                        onToggle={() => setOpen((previous) => ({ ...previous, [file.path]: !previous[file.path] }))}
                        side={<LineCounts added={file.added} removed={file.deleted} />}
                    >
                        <CheckpointFileBody file={file} whole={loaded === null && heldBack ? whole : null} />
                    </ChangedFileLine>
                )
            )}
        </ChangedFilesCard>
    );
}

interface FileReviews {
    readonly path: string;
    readonly count: number;
    readonly reviews: readonly ReviewEntry[];
}

type OpenFiles = Record<string, boolean>;

interface ProviderReviewFilesProps {
    reviews: readonly FileReviews[];
    open: OpenFiles;
    setOpen: Dispatch<SetStateAction<OpenFiles>>;
}

function ProviderReviewFiles({ reviews, open, setOpen }: ProviderReviewFilesProps) {
    const { t } = useTranslation('agent-chat');
    const stack = useReviewStack(reviews.filter(({ path }) => open[path] === true).flatMap(({ reviews }) => reviews));

    return reviews.map(({ path, count, reviews }) => (
        <ChangedFileLine
            key={path}
            path={path}
            open={open[path] === true}
            onToggle={() => setOpen((previous) => ({ ...previous, [path]: !previous[path] }))}
            side={<span className={LINE_SIDE}>{t('work.edits', { count })}</span>}
        >
            <ReviewStackView entries={reviews} stack={stack} />
        </ChangedFileLine>
    ));
}

interface ProviderChangedFilesProps {
    tools: ChatToolItem[];
    open: OpenFiles;
    setOpen: Dispatch<SetStateAction<OpenFiles>>;
    revealNonce: number;
}

/* The fallback card, built from what the CLI itself reported about its edits. */
function ProviderChangedFiles({ tools, open, setOpen, revealNonce }: ProviderChangedFilesProps) {
    const byPath = new Map<string, { edits: FileChange[]; patches: ChatFileChange[] }>();

    const entryFor = (path: string) => {
        const existing = byPath.get(path);

        if (existing) {
            return existing;
        }

        const created = { edits: [] as FileChange[], patches: [] as ChatFileChange[] };
        byPath.set(path, created);

        return created;
    };

    for (const tool of tools) {
        const patches = unifiedChanges(tool);

        if (patches.length > 0) {
            for (const patch of patches) {
                entryFor(patch.path).patches.push(patch);
            }

            continue;
        }

        for (const change of fileChanges(tool.name, tool.input)) {
            entryFor(change.path || tool.id).edits.push(change);
        }
    }

    const reviews = [...byPath].map(([path, entry]) => ({
        path,
        count: entry.patches.length + entry.edits.length,
        reviews: reviewEntries(entry.patches, entry.edits)
    }));

    return (
        <ChangedFilesCard paths={[...byPath.keys()]} revealNonce={revealNonce}>
            <ProviderReviewFiles reviews={reviews} open={open} setOpen={setOpen} />
        </ChangedFilesCard>
    );
}
