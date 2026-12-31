import './test-setup.ts';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { FakeEditorEngine } from '@adecore/editor/fake';
import type { Diagnostic } from '@adecore/lsp';
import { EditorLanguage } from './editor-language.ts';
import { ProjectLanguage } from './project-language.ts';
import { countsOf, problemFilter, ProjectProblems, type ProblemReport, type ProblemSource } from './project-problems.ts';
import { FakeLanguageService, ManualTimers } from './testing.ts';

const { requestAnimationFrame: realRequest, cancelAnimationFrame: realCancel } = globalThis;

afterEach(() => {
    globalThis.requestAnimationFrame = realRequest;
    globalThis.cancelAnimationFrame = realCancel;
});

/* Frames that wait until the test runs them. */
function manualFrames(): { run(): void; readonly waiting: number } {
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;

    globalThis.requestAnimationFrame = (callback) => {
        frames.set(++next, callback);

        return next;
    };

    globalThis.cancelAnimationFrame = (frame) => void frames.delete(frame);

    return {
        run: () => {
            const due = [...frames.values()];
            frames.clear();
            due.forEach((callback) => callback(0));
        },
        get waiting() {
            return frames.size;
        }
    };
}

function at(line: number, message = 'Problem', severity: Diagnostic['severity'] = 1): Diagnostic {
    return {
        range: { start: { line, character: 0 }, end: { line, character: 3 } },
        message,
        severity
    };
}

test('a report touches only its own file, and a clean file reported clean again tells nobody', () => {
    const problems = new ProjectProblems(new FakeLanguageService());
    let told = 0;
    problems.subscribe(() => told++);
    problems.report('b.ts', 'ts', [at(4), at(1, 'Worse', 1), at(0, 'Mild', 2)]);
    problems.report('a.ts', 'ts', [at(2)]);
    const first = problems.getSnapshot();

    expect(first.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
    expect(first[1]!.rows.map((row) => row.diagnostic.message)).toEqual(['Worse', 'Problem', 'Mild']);
    expect(problems.getSnapshot()).toBe(first);

    problems.report('a.ts', 'ts', [at(3)]);
    const second = problems.getSnapshot();

    expect(second[1]).toBe(first[1]);
    expect(second[0]!.rows[0]!.diagnostic.range.start.line).toBe(3);

    const before = told;
    problems.report('c.ts', 'ts', []);

    expect(told).toBe(before);
    expect(problems.getSnapshot()).toBe(second);

    problems.report('a.ts', 'ts', []);

    expect(problems.getSnapshot().map((file) => file.path)).toEqual(['b.ts']);

    problems.dispose();
});

test('an edit moves the problems of a file without telling the listeners or copying the ones before it', async () => {
    const service = new FakeLanguageService();
    const project = new ProjectLanguage(service);
    const editor = new FakeEditorEngine().mount({} as HTMLElement, { text: 'one\ntwo\nthree', theme: 'light' });
    const uri = 'file:///work/src/lines.ts';
    const language = new EditorLanguage(project, editor, uri, 'typescript', new ManualTimers());
    await language.document.ready;
    service.report({ uri, source: 'ts', diagnostics: [at(0, 'First'), at(2, 'Last')] });
    let told = 0;
    language.diagnostics.onChange(() => told++);
    const [first] = language.diagnostics.problems;
    editor.type('one\ntwo\n\nthree');

    expect(told).toBe(0);
    expect(language.diagnostics.problems[0]!.diagnostic).toBe(first!.diagnostic);
    expect(language.diagnostics.problems[1]!.diagnostic.range.start.line).toBe(3);
    expect(language.diagnostics.counts()).toEqual({ error: 2, warning: 0, info: 0 });

    language.dispose();
    project.dispose();
});

test('a project lists the reports of the source its host hands it, and lets go of it when disposed', () => {
    const service = new FakeLanguageService();
    const listeners = new Set<(report: ProblemReport) => void>();

    const source: ProblemSource = (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
    };

    const project = new ProjectLanguage(service, { problemSource: source });

    for (const listener of listeners) {
        listener({ path: 'src/held-elsewhere.ts', server: 'ts', diagnostics: [at(1)] });
    }

    service.report({ uri: 'file:///work/src/a.ts', source: 'ts', diagnostics: [at(0)] });

    expect(project.problems.getSnapshot().map((file) => [file.path, file.rows[0]!.server])).toEqual([['src/held-elsewhere.ts', 'ts']]);

    project.dispose();

    expect(listeners.size).toBe(0);
});

test('without a source of its own a project lists what the service reports, by the path in its folder', () => {
    const service = new FakeLanguageService();
    const project = new ProjectLanguage(service, { folder: '/work' });
    service.report({ uri: 'file:///work/src/a.ts', source: 'ts', diagnostics: [at(0)] });

    expect(project.problems.getSnapshot().map((file) => file.path)).toEqual(['src/a.ts']);

    project.dispose();
});

test('the totals follow every report, for each server of a file on its own', () => {
    const problems = new ProjectProblems(new FakeLanguageService());
    const none = problems.getCounts();
    problems.report('a.ts', 'ts', [at(1), at(2, 'Mild', 2), at(3, 'Hint', 4)]);
    problems.report('a.ts', 'lint', [at(1, 'Note', 3), at(2)]);
    problems.report('b.ts', 'ts', [at(1)]);

    expect(none).toEqual({ error: 0, warning: 0, info: 0 });
    expect(problems.getCounts()).toEqual({ error: 3, warning: 1, info: 1 });

    const before = problems.getCounts();
    problems.report('b.ts', 'ts', [at(9)]);

    expect(problems.getCounts()).toBe(before);

    problems.report('a.ts', 'lint', []);

    expect(problems.getCounts()).toEqual({ error: 2, warning: 1, info: 0 });
    expect(problems.getCounts()).toEqual(countsOf(problems.getSnapshot()));

    problems.dispose();
});

test('many reports tell a frame listener once, with everything in', () => {
    const frames = manualFrames();
    const problems = new ProjectProblems(new FakeLanguageService());
    const seen: number[] = [];
    let told = 0;
    problems.subscribe(() => told++);
    const stop = problems.subscribeFrame(() => seen.push(problems.getSnapshot().length));

    for (let i = 0; i < 50; i++) {
        problems.report(`${i}.ts`, 'ts', [at(i)]);
    }

    expect(told).toBe(50);
    expect(seen).toEqual([]);

    frames.run();

    expect(seen).toEqual([50]);

    problems.report('last.ts', 'ts', [at(1)]);
    frames.run();

    expect(seen).toEqual([50, 51]);

    stop();
    problems.report('unheard.ts', 'ts', [at(1)]);

    expect(frames.waiting).toBe(0);

    problems.dispose();
});

test('a disposed store calls off the frame it asked for', () => {
    const frames = manualFrames();
    const problems = new ProjectProblems(new FakeLanguageService());
    problems.subscribeFrame(() => undefined);
    problems.report('a.ts', 'ts', [at(1)]);

    expect(frames.waiting).toBe(1);

    problems.dispose();

    expect(frames.waiting).toBe(0);
});

test('files that come and go between reads keep the list in order', () => {
    const problems = new ProjectProblems(new FakeLanguageService());
    const paths = (): string[] => problems.getSnapshot().map((file) => file.path);

    for (const path of ['m.ts', 'c.ts', 'z.ts']) {
        problems.report(path, 'ts', [at(1)]);
    }

    expect(paths()).toEqual(['c.ts', 'm.ts', 'z.ts']);

    problems.report('c.ts', 'ts', []);
    problems.report('a.ts', 'ts', [at(1)]);
    problems.report('c.ts', 'ts', [at(2)]);
    problems.report('m.ts', 'ts', []);
    problems.report('É.ts', 'ts', [at(1)]);

    expect(paths()).toEqual(['a.ts', 'c.ts', 'É.ts', 'z.ts']);

    problems.dispose();
});

test('a filter keeps matching problems by message, path and severity, and reads only the files that changed', () => {
    const problems = new ProjectProblems(new FakeLanguageService());
    problems.report('a.ts', 'ts', [at(1, 'Unused name', 2), at(2, 'Missing type')]);
    problems.report('unused.ts', 'ts', [at(1, 'Missing type')]);
    problems.report('z.ts', 'ts', [at(1, 'Missing type')]);
    const filter = problemFilter({ text: ' UNUSED ' });
    const first = filter(problems.getSnapshot());

    expect(first.map((file) => [file.path, file.rows.map((row) => row.diagnostic.message)])).toEqual([
        ['a.ts', ['Unused name']],
        ['unused.ts', ['Missing type']]
    ]);

    const untouched = problems.getSnapshot()[0]!;
    const reads = spyOn(untouched.rows as unknown[], 'filter');
    problems.report('z.ts', 'ts', [at(1, 'Unused import', 2)]);
    const second = filter(problems.getSnapshot());

    expect(second.map((file) => file.path)).toEqual(['a.ts', 'unused.ts', 'z.ts']);
    expect(second[0]).toBe(first[0]);
    expect(reads).not.toHaveBeenCalled();
    expect(problemFilter({ hidden: new Set(['warning']) })(problems.getSnapshot()).map((file) => file.path)).toEqual(['a.ts', 'unused.ts']);
    expect(problemFilter({})(problems.getSnapshot())).toBe(problems.getSnapshot());

    problems.dispose();
});
