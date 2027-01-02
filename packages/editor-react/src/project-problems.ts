import type { Diagnostic, LanguageService } from '@adecore/lsp';
import { problemCountsOf, severityOf, type ProblemCounts } from './diagnostics-model.ts';
import { comparePositions } from './positions.ts';

/* One problem of a file and the server that reported it. */
export interface ProblemRow {
    readonly diagnostic: Diagnostic;
    readonly server: string;
}

/* A file with problems; its path is a stored path (relative to the project folder, absolute outside it). */
export interface ProblemFile {
    readonly path: string;
    readonly rows: readonly ProblemRow[];
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2, hint: 3 } as const;

/* Worst first, then in the order of the file. */
function compareRows(left: ProblemRow, right: ProblemRow): number {
    return (
        SEVERITY_ORDER[severityOf(left.diagnostic)] - SEVERITY_ORDER[severityOf(right.diagnostic)] ||
        comparePositions(left.diagnostic.range.start, right.diagnostic.range.start)
    );
}

/* One report of a file's problems; `path` is a stored path, as `ProblemFile.path` is. */
export interface ProblemReport {
    readonly path: string;
    readonly server: string;
    readonly diagnostics: readonly Diagnostic[];
}

export interface ProblemsHost {
    /* Where `project.problems` reads its reports, such as a machine that also reports files no editor here holds; the service's diagnostics without one. */
    readonly problemSource?: ProblemSource;
    /* Asks the servers of `uri` for the problems of every file they know and lists them in `project.problems`; false when none offers them. Without it the service's workspace diagnostics are pulled. */
    pullWorkspaceProblems?(uri: string, options: { readonly signal?: AbortSignal }): Promise<boolean>;
}

/* Hands every report to `listener` until the function it returns runs. */
export type ProblemSource = (listener: (report: ProblemReport) => void) => () => void;

/* The diagnostics a service reports, by the stored path `pathOf` gives each URI. */
export function serviceProblems(service: LanguageService, pathOf: (uri: string) => string = (uri) => uri): ProblemSource {
    return (listener) => {
        const subscription = service.onDiagnostics((report) => listener({ path: pathOf(report.uri), server: report.source, diagnostics: report.diagnostics }));

        return () => subscription.dispose();
    };
}

/* Runs `action` in the next frame, or soon after on a page without frames; the function it returns calls it off. */
function nextFrame(action: () => void): () => void {
    if (typeof requestAnimationFrame === 'function') {
        const frame = requestAnimationFrame(action);

        return () => cancelAnimationFrame(frame);
    }

    const timer = setTimeout(action, 16);

    return () => clearTimeout(timer);
}

/*
 * Each report replaces the previous diagnostics from that source for the file. Files with no
 * remaining problems drop out. Hints remain editor annotations rather than listed problems.
 */
export class ProjectProblems {
    private readonly reports = new Map<string, Map<string, readonly Diagnostic[]>>();
    private readonly files = new Map<string, ProblemFile>();
    private readonly listeners = new Set<() => void>();
    private readonly frameListeners = new Set<() => void>();
    private readonly stop: () => void;
    private cancelFrame: (() => void) | null = null;
    private counts: ProblemCounts = { error: 0, warning: 0, info: 0 };

    /* The paths of `files` in the order of the last snapshot; `orderStale` once a file came or went. */
    private order: string[] = [];
    private orderStale = false;

    /* Made on first read after a report, so a project nobody lists does no sorting. */
    private snapshot: readonly ProblemFile[] | null = [];

    /* A service stands for `serviceProblems(service, pathOf)`. */
    constructor(source: ProblemSource | LanguageService, pathOf?: (uri: string) => string) {
        const listen = typeof source === 'function' ? source : serviceProblems(source, pathOf);
        this.stop = listen((report) => this.report(report.path, report.server, report.diagnostics));
    }

    report(path: string, server: string, diagnostics: readonly Diagnostic[]): void {
        const kept = diagnostics.filter((diagnostic) => severityOf(diagnostic) !== 'hint');
        const servers = this.reports.get(path) ?? new Map<string, readonly Diagnostic[]>();
        const before = servers.get(server) ?? [];

        if (kept.length === 0 && !servers.has(server)) {
            // A clean file reported clean again, as servers do after every edit.
            return;
        }

        this.recount(before, kept);

        if (kept.length === 0) {
            servers.delete(server);
        } else {
            servers.set(server, kept);
        }

        if (servers.size === 0) {
            this.reports.delete(path);
            this.files.delete(path);
            this.orderStale = true;
        } else {
            if (!this.files.has(path)) {
                this.orderStale = true;
            }

            this.reports.set(path, servers);
            const rows = [...servers].flatMap(([name, list]) => list.map((diagnostic): ProblemRow => ({ diagnostic, server: name }))).sort(compareRows);
            this.files.set(path, { path, rows });
        }

        this.snapshot = null;

        for (const listener of [...this.listeners]) {
            listener();
        }

        if (this.frameListeners.size > 0) {
            this.cancelFrame ??= nextFrame(() => {
                this.cancelFrame = null;

                for (const listener of [...this.frameListeners]) {
                    listener();
                }
            });
        }
    }

    private recount(before: readonly Diagnostic[], after: readonly Diagnostic[]): void {
        const gone = problemCountsOf(before);
        const come = problemCountsOf(after);

        if (gone.error === come.error && gone.warning === come.warning && gone.info === come.info) {
            return;
        }

        this.counts = {
            error: this.counts.error + come.error - gone.error,
            warning: this.counts.warning + come.warning - gone.warning,
            info: this.counts.info + come.info - gone.info
        };
    }

    /* The same array until the next report, which is what a store a component reads must hand out. */
    getSnapshot = (): readonly ProblemFile[] => {
        if (this.snapshot === null) {
            if (this.orderStale) {
                // In the order they had, so sorting a list that gained a few files is little more than walking it.
                const known = new Set(this.order);
                const kept = this.order.filter((path) => this.files.has(path));
                const come = [...this.files.keys()].filter((path) => !known.has(path));
                this.order = [...kept, ...come].sort((left, right) => left.localeCompare(right));
                this.orderStale = false;
            }

            this.snapshot = this.order.map((path) => this.files.get(path)!);
        }

        return this.snapshot;
    };

    /* The problems of every file together, kept up with each report; the same object until a number changes. */
    getCounts = (): ProblemCounts => this.counts;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    };

    /* Like `subscribe`, but told at most once a frame however many reports came in, for a list of the whole project. */
    subscribeFrame = (listener: () => void): (() => void) => {
        this.frameListeners.add(listener);

        return () => {
            this.frameListeners.delete(listener);
        };
    };

    dispose(): void {
        this.stop();
        this.cancelFrame?.();
        this.cancelFrame = null;
        this.listeners.clear();
        this.frameListeners.clear();
    }
}

export function countsOf(files: readonly ProblemFile[]): ProblemCounts {
    return problemCountsOf(files.flatMap((file) => file.rows.map((row) => row.diagnostic)));
}

/* What a list of problems shows of them; without a field it leaves nothing out for it. */
export interface ProblemQuery {
    /* Kept in the message of a problem or in the path of its file, in any case. */
    readonly text?: string;
    readonly hidden?: ReadonlySet<keyof ProblemCounts>;
}

/*
 * Narrows a snapshot of `ProjectProblems` down to `query`, leaving out files with nothing left. It keeps what it
 * made of each file, so the next snapshot costs only the files a report changed, and those that did not
 * change come back as the same objects. Keep one filter for as long as the query stays the same.
 */
export function problemFilter({ text = '', hidden = new Set() }: ProblemQuery): (files: readonly ProblemFile[]) => readonly ProblemFile[] {
    const needle = text.trim().toLowerCase();
    const narrowed = new WeakMap<ProblemFile, ProblemFile>();

    if (needle === '' && hidden.size === 0) {
        return (files) => files;
    }

    const narrow = (file: ProblemFile): ProblemFile => {
        const named = file.path.toLowerCase().includes(needle);

        const rows = file.rows.filter(({ diagnostic }) => {
            const severity = severityOf(diagnostic);

            return (severity === 'hint' || !hidden.has(severity)) && (named || diagnostic.message.toLowerCase().includes(needle));
        });

        return rows.length === file.rows.length ? file : { path: file.path, rows };
    };

    return (files) =>
        files
            .map((file) => {
                const shown = narrowed.get(file) ?? narrow(file);
                narrowed.set(file, shown);

                return shown;
            })
            .filter((file) => file.rows.length > 0);
}
