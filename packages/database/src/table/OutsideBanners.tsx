import { Banner, Button, Dialog, ScrollArea } from '@adecore/ui';
import { formatClock, formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChangeAuthor } from '../client/types.ts';
import { CODE_TEXT } from '../code-text.ts';
import { draftOf } from '../grid/edit-value.ts';
import type { EditValue } from '../protocol/index.ts';
import { shorten } from './command-field.ts';
import type { EditConflict } from './edit-conflicts.ts';
import type { OutsideChange } from './outside-change.ts';
import { describeKey, valueText } from './pending.ts';

// Stands in for the name while the sentence is translated, so a name is never read as part of it.
const NAME = '\u0000';

// Enough to recognize a value by, while a whole text or file would push the table out of view.
const SHOWN_CHARACTERS = 80;

// The banner stays a few lines at most, however many columns two people changed. Compare shows them all.
const SHOWN_COLUMNS = 3;

// Two long values are shown from a little before where they part, a piece at a time.
const SHARED_CHARACTERS = 200;
const COMPARED_CHARACTERS = 100_000;

interface OutsideBannerProps {
    change: OutsideChange;
    /* How many edits a person has not submitted. */
    edits: number;
    onReload(): void;
}

/* Says who changed the table on screen and leaves loading it to the person. */
export function OutsideBanner({ change, edits, onReload }: OutsideBannerProps) {
    const { t } = useTranslation('database');

    const sentence = (): string => {
        if (change.wide) {
            return t('table.outside.database', { name: NAME });
        }

        if (edits > 0 || change.kind === 'schema') {
            return t('table.outside.table', { name: NAME });
        }

        return change.count === 1
            ? t('table.outside.rows', { name: NAME })
            : t('table.outside.rowsRepeated', { name: NAME, times: formatNumber(change.count), time: formatClock(change.since) });
    };

    const [before, after] = change.by === undefined ? [t('table.changed')] : sentence().split(NAME);

    return (
        <Banner
            icon={RefreshCw}
            tone="neutral"
            message={
                <>
                    {before}
                    {change.by !== undefined && <Author by={change.by} />}
                    {after}
                    {edits > 0 && ` ${t('table.outside.edits', { count: edits, formatted: formatNumber(edits) })}`}
                </>
            }
            className="shrink-0 pt-2"
        >
            <Button size="xs" onClick={onReload}>
                {t('table.reload')}
            </Button>
        </Banner>
    );
}

function Author({ by }: { by: ChangeAuthor }) {
    if (by.open === undefined) {
        return <span className="font-medium">{by.name}</span>;
    }

    return (
        <button type="button" className="font-medium hover:underline focus-visible:underline" onClick={() => by.open?.()}>
            {by.name}
        </button>
    );
}

interface ConflictBannerProps {
    conflict: EditConflict;
    /* What the person made of the row, by column. */
    mine: Readonly<Record<string, EditValue>>;
    onUseTheirs(): void;
    onKeepMine(): void;
}

/* One row at a time: what somebody else put in the cells a person edited, and which of the two stays. */
export function ConflictBanner({ conflict, mine, onUseTheirs, onKeepMine }: ConflictBannerProps) {
    const { t } = useTranslation('database');
    const [comparing, setComparing] = useState(false);
    const theirs = Object.entries(conflict.theirs).map(([column, value]) => ({ column, value, text: valueText(value) }));
    const shown = theirs.slice(0, SHOWN_COLUMNS).map(({ column, text }) => `${column} = ${shorten(text, SHOWN_CHARACTERS)}`);
    const left = theirs.length - shown.length;
    const values = [...shown, ...(left === 0 ? [] : [t('table.outside.moreColumns', { count: left, formatted: formatNumber(left) })])].join(', ');
    const cut = left > 0 || theirs.some(({ column, text }) => text.length > SHOWN_CHARACTERS || comparedText(mine[column]).length > SHOWN_CHARACTERS);
    const row = describeKey(conflict.key);

    return (
        <Banner icon={CircleAlert} tone="error" message={t('table.outside.conflict', { row, values })} className="shrink-0 pt-2">
            {cut && (
                <Button size="xs" onClick={() => setComparing(true)}>
                    {t('table.outside.compare')}
                </Button>
            )}
            <Dialog.Root open={comparing} onOpenChange={setComparing}>
                <Dialog.Popup className="flex max-h-[calc(100vh-96px)] w-[960px] max-w-[calc(100vw-48px)] flex-col p-5">
                    <Dialog.Title>{t('table.outside.compareTitle', { row })}</Dialog.Title>
                    <div className="mt-4 flex min-h-0 flex-col gap-4 overflow-y-auto">
                        {theirs.map(({ column, value }) => (
                            <Comparison key={column} column={column} theirs={value} mine={mine[column]} />
                        ))}
                    </div>
                </Dialog.Popup>
            </Dialog.Root>
            <Button size="xs" onClick={onUseTheirs}>
                {t('table.outside.useTheirs')}
            </Button>
            <Button size="xs" onClick={onKeepMine}>
                {t('table.outside.keepMine')}
            </Button>
        </Banner>
    );
}

interface UncheckedBannerProps {
    deletes: number;
    onRetry(): void;
    onOverwrite(): void;
}

/* The table changed during every check, so nobody knows whether the edited cells still hold what the page showed. */
export function UncheckedBanner({ deletes, onRetry, onOverwrite }: UncheckedBannerProps) {
    const { t } = useTranslation('database');

    const consequence =
        deletes === 0 ? t('table.outside.overwrites') : t('table.outside.overwritesAndDeletes', { count: deletes, formatted: formatNumber(deletes) });

    return (
        <Banner icon={CircleAlert} tone="error" message={`${t('table.outside.unchecked')} ${consequence}`} className="shrink-0 pt-2">
            <Button size="xs" onClick={onRetry}>
                {t('table.retry')}
            </Button>
            <Button size="xs" onClick={onOverwrite}>
                {t('table.outside.overwrite')}
            </Button>
        </Banner>
    );
}

interface ComparisonProps {
    column: string;
    theirs: EditValue;
    mine: EditValue | undefined;
}

/* The word for a value that has no text of its own, or `null` for one that has. */
function wordOf(value: EditValue | undefined): 'NULL' | 'DEFAULT' | null {
    if (value === undefined || (value !== null && typeof value === 'object' && value.kind === 'default')) {
        return 'DEFAULT';
    }

    return value === null ? 'NULL' : null;
}

function comparedText(value: EditValue | undefined): string {
    return wordOf(value) ?? draftOf(value ?? null);
}

/* The nearest place at or before `index` to cut a text without leaving half of a surrogate pair. */
function cutBefore(text: string, index: number): number {
    return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(Math.max(0, index - 1), index + 1)) ? index - 1 : index;
}

function Comparison({ column, theirs, mine }: ComparisonProps) {
    const { t } = useTranslation('database');
    const [shown, setShown] = useState(COMPARED_CHARACTERS);
    const sides = [
        { label: t('table.outside.theirs'), text: comparedText(theirs), word: wordOf(theirs) },
        { label: t('table.outside.mine'), text: comparedText(mine), word: wordOf(mine) }
    ];
    const [first, second] = sides.map((side) => side.text) as [string, string];
    let shared = 0;

    while (shared < first.length && shared < second.length && first[shared] === second[shared]) {
        shared++;
    }

    const from = cutBefore(first, Math.max(0, shared - SHARED_CHARACTERS));

    return (
        <section className="flex min-w-0 flex-col gap-1.5">
            <h3 className={`${CODE_TEXT} text-text`}>{column}</h3>
            <div className="grid min-w-0 grid-cols-2 gap-3">
                {sides.map(({ label, text, word }) => (
                    <div key={label} className="flex min-w-0 flex-col gap-1">
                        <span className="text-xs text-text-muted">{label}</span>
                        <ScrollArea
                            render={<pre aria-label={`${column}, ${label}`} />}
                            className="max-h-64 grow rounded-lg border border-border bg-surface"
                            viewportClassName={`p-2 ${CODE_TEXT} break-words whitespace-pre-wrap text-text`}
                        >
                            {word === null ? (
                                <>
                                    {from > 0 && '…'}
                                    {text.slice(from, cutBefore(text, from + shown))}
                                    {text.length > from + shown && '…'}
                                </>
                            ) : (
                                <span className={clsx('text-text-faint', word === 'DEFAULT' && 'italic')}>{word}</span>
                            )}
                        </ScrollArea>
                    </div>
                ))}
            </div>
            {sides.some(({ text }) => text.length > from + shown) && (
                <Button size="xs" className="self-start" onClick={() => setShown((now) => now + COMPARED_CHARACTERS)}>
                    {t('table.outside.compareMore')}
                </Button>
            )}
        </section>
    );
}
