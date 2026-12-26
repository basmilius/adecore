import type { EditorLineHighlight } from '@adecore/editor';
import { sourceLineOf, type DiffLineRow, type DiffSplit } from '@adecore/merge';
import { useOverlayScrollbars } from '@adecore/ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DiffOverlays } from './diff-overlays.tsx';
import { repaintOnTokens, type DiffSourceSide } from './diff-syntax.ts';
import type { DiffViewProps } from './diff-view-props.ts';
import { wordMarks } from './diff-wordmarks.ts';
import { applyDiffSettings, mountDiffEditor, type MountedDiff } from './mounted-diff.ts';
import { splitAlignment } from './split-alignment.ts';
import { SplitScroll } from './split-scroll.ts';

const SIDES = ['old', 'new'] as const;

const NO_SCROLLERS: Record<DiffSourceSide, HTMLElement | null> = { old: null, new: null };

interface MountedSplit {
    old: MountedDiff;
    new: MountedDiff;
    drive(side: DiffSourceSide): void;
    update(run: () => void): void;
}

interface SplitViewProps extends DiffViewProps {
    display: DiffSplit;
    unfold(id: number): void;
    blocked: ReadonlySet<number>;
}

export function SplitDiffView({
    engine,
    document,
    display,
    unfold,
    blocked,
    theme,
    tokens,
    wrap = true,
    fill = false,
    maxHeight,
    label,
    numbered = true,
    className,
    ref,
    onMount,
    onSource
}: SplitViewProps) {
    const { t } = useTranslation('editor');
    const emphasis = useMemo(() => wordMarks(document), [document]);
    const oldElement = useRef<HTMLDivElement>(null);
    const newElement = useRef<HTMLDivElement>(null);
    const current = useRef({ document, display, tokens, theme, wrap, label });
    const applied = useRef({ theme, wrap, label });
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    const [mounted, setMounted] = useState<MountedSplit | null>(null);
    const [height, setHeight] = useState(0);
    const [scrollers, setScrollers] = useState<Record<DiffSourceSide, HTMLElement | null>>(NO_SCROLLERS);
    const oldScrollbars = useOverlayScrollbars(scrollers.old, { axis: 'both' });
    const newScrollbars = useOverlayScrollbars(scrollers.new, { axis: 'both' });

    useLayoutEffect(() => {
        current.current = { document, display, tokens, theme, wrap, label };
    });

    useLayoutEffect(() => {
        const oldHost = oldElement.current;
        const newHost = newElement.current;

        if (oldHost === null || newHost === null) {
            return;
        }

        const { display, theme, wrap, label } = current.current;
        applied.current = { theme, wrap, label };

        const mount = (side: DiffSourceSide, host: HTMLElement): MountedDiff =>
            mountDiffEditor(engine, host, display[side].text, { theme, wrap, label }, 'diff-alignment');

        const old = mount('old', oldHost);
        let fresh: MountedDiff;

        try {
            fresh = mount('new', newHost);
        } catch (error) {
            old.editor.dispose();

            throw error;
        }

        const sides = { old, new: fresh };
        let stopped = false;
        let pending = false;
        let failed = false;
        const scroll = new SplitScroll({ old: old.editor, new: fresh.editor });
        let aligning = false;
        let updating = false;

        const fail = (error: unknown): void => {
            failed = true;
            setFailure({ error });
        };

        const measure = (): void => setHeight(Math.max(sides.old.editor.getContentHeight(), sides.new.editor.getContentHeight()));

        const align = (): void => {
            if (pending || stopped || failed) {
                return;
            }

            pending = true;

            // Intrinsic measurements arrive after each render; align both editors before the next paint.
            queueMicrotask(() => {
                pending = false;

                if (stopped || failed) {
                    return;
                }

                aligning = true;

                try {
                    const rows = splitAlignment(
                        current.current.display.aligned,
                        (line) => sides.old.editor.getLineHeight(line),
                        (line) => sides.new.editor.getLineHeight(line)
                    );

                    sides.old.rows.set(rows.old);
                    sides.new.rows.set(rows.new);
                } catch (error) {
                    fail(error);

                    return;
                } finally {
                    aligning = false;
                }

                try {
                    measure();
                    scroll.sync();
                } catch (error) {
                    fail(error);
                }
            });
        };

        const update = (run: () => void): void => {
            updating = true;

            try {
                run();
            } finally {
                updating = false;
            }

            align();
        };

        const stops = SIDES.flatMap((side) => [
            sides[side].editor.onLineHeights(align),
            sides[side].editor.onViewChange(() => {
                if (stopped || failed || aligning || updating) {
                    return;
                }

                try {
                    measure();
                    scroll.changed(side);
                } catch (error) {
                    fail(error);
                }
            })
        ]);

        setMounted({ old: sides.old, new: sides.new, update, drive: (side) => scroll.drive(side) });
        setScrollers({ old: oldHost.querySelector<HTMLElement>('.se-viewport'), new: newHost.querySelector<HTMLElement>('.se-viewport') });
        measure();

        return () => {
            stopped = true;
            setScrollers(NO_SCROLLERS);

            for (const stop of stops) {
                stop();
            }

            for (const side of SIDES) {
                sides[side].editor.dispose();
            }
        };
    }, [engine]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine) {
            return;
        }

        mounted.update(() => {
            for (const side of SIDES) {
                const { editor, actions } = mounted[side];
                editor.setText(display[side].text);

                editor.setLineNumbers((line) => {
                    const row = current.current.display[side].rows[line];

                    return row === undefined || !numbered ? null : String(row[side]!.number);
                });

                const highlights: EditorLineHighlight[] = [];

                for (const [index, row] of display[side].rows.entries()) {
                    if (row.change === 'context') {
                        continue;
                    }

                    highlights.push({
                        startLine: index + 1,
                        endLine: index + 1,
                        color: side === 'old' ? '--editor-deleted' : '--editor-added',
                        bar: side === 'old' ? 'hatched' : 'solid',
                        emphasis: [emphasis[side].get(row[side]!.index) ?? []]
                    });
                }

                editor.setLineHighlights(highlights);

                editor.setChangeMarks(
                    highlights.map((highlight) => ({ startLine: highlight.startLine, endLine: highlight.endLine, kind: side === 'old' ? 'deleted' : 'added' }))
                );

                actions.set(display[side].rows.flatMap((row, line) => (row.noNewline === undefined ? [] : [{ id: `no-newline-${line}`, line }])));
            }
        });
    }, [mounted, engine, display, emphasis, numbered]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine) {
            return;
        }

        for (const side of SIDES) {
            mounted[side].editor.setLineLabels((line) => {
                const row = display[side].rows[line];

                if (row === undefined || row.change === 'context') {
                    return null;
                }

                if (!numbered) {
                    return t(side === 'old' ? 'diff.removedLine' : 'diff.addedLine');
                }

                return t(side === 'old' ? 'diff.removed' : 'diff.added', { number: row[side]!.number });
            });
        }
    }, [mounted, engine, display, t, numbered]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine) {
            return;
        }

        const next = { theme, wrap, label };

        mounted.update(() => {
            for (const side of SIDES) {
                applyDiffSettings(mounted[side].editor, applied.current, next);
            }
        });

        applied.current = next;
    }, [mounted, engine, theme, wrap, label]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine) {
            return;
        }

        const refresh = (): void => {
            for (const side of SIDES) {
                mounted[side].editor.setLineTokens((line) => {
                    const row = current.current.display[side].rows[line];

                    return row === undefined ? null : current.current.tokens?.get(side, row[side]!.index);
                });
            }
        };

        refresh();

        return repaintOnTokens(oldElement.current?.ownerDocument.defaultView, tokens, refresh);
    }, [mounted, engine, display, tokens]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine) {
            return;
        }

        const stops = SIDES.map((side) => onMount?.(mounted[side].editor, side));

        return () => {
            for (const stop of stops) {
                stop?.();
            }
        };
    }, [mounted, engine, onMount]);

    useLayoutEffect(() => {
        if (mounted === null || mounted.old.engine !== engine || onSource === undefined) {
            return;
        }

        // The old pane's rows lose their new side in the split, so it reads the rows as they were aligned.
        const rowsOf = (side: DiffSourceSide): readonly DiffLineRow[] =>
            side === 'new'
                ? current.current.display.new.rows
                : current.current.display.aligned.flatMap((entry) => (entry.kind === 'line' && entry.old !== undefined ? [entry.row] : []));

        const stops = SIDES.map((side) => {
            const { editor } = mounted[side];

            return onSource({
                editor,
                side,
                at: () => {
                    const caret = editor.getCaret();

                    return sourceLineOf(rowsOf(side), current.current.document.hunks, caret.line, caret.character, side);
                }
            });
        });

        return () => {
            for (const stop of stops) {
                stop?.();
            }
        };
    }, [mounted, engine, onSource]);

    const limit = maxHeight !== undefined && Number.isFinite(maxHeight) && maxHeight > 0 ? maxHeight : Infinity;

    if (failure !== null) {
        throw failure.error;
    }

    return (
        <div
            className={`adecore-editor-diff adecore-editor-diff-split ${className ?? ''}`}
            ref={ref}
            role="group"
            aria-label={label}
            data-scroll={fill || height > limit}
            style={{ height: fill ? '100%' : Math.min(height, limit) }}
        >
            {SIDES.map((side) => {
                const drive = (): void => {
                    mounted?.drive(side);
                };

                return (
                    <div
                        key={side}
                        className="adecore-editor-diff-side"
                        data-side={side}
                        role="group"
                        aria-label={t(`diff.${side}Side`)}
                        onWheelCapture={drive}
                        onFocusCapture={drive}
                        onPointerDownCapture={drive}
                        onKeyDownCapture={drive}
                    >
                        <div ref={side === 'old' ? oldElement : newElement} className="adecore-editor-diff-surface" />
                        {side === 'old' ? oldScrollbars : newScrollbars}
                        {mounted !== null && mounted[side].engine === engine && (
                            <DiffOverlays mounted={mounted[side]} display={display[side]} unfold={unfold} blocked={blocked} />
                        )}
                    </div>
                );
            })}
        </div>
    );
}
