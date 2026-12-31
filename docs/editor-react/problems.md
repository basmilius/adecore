# Problems

A language server's diagnostics become problems in two places: the markers of the file in an editor, and a store of every file's problems for a problems panel.

## In a file

The `DiagnosticsFeature` (`language.diagnostics`) turns the service's diagnostics into [markers](/editor/decorations#problems). A report replaces the earlier one of the same `source`, so two servers do not erase each other. The markers fade unused code and strike through deprecated code. The [hover card](/editor-react/hover) lists the problems at the pointer. `step` and `goToFirst` [`announce`](/editor/accessibility#saying-things) the severity and message of the problem they land on.

| Member               | What it does                                                              |
| -------------------- | ------------------------------------------------------------------------- |
| `problems`           | The problems of the file, as `Problem`s                                   |
| `counts()`           | `{ error, warning, info }`                                                |
| `at(position)`       | The problems at a position                                                |
| `step(direction)`    | Puts the caret on the next or previous problem, as F2 and Alt+Shift+F2 do |
| `goToFirst()`        | Puts the caret on the first problem                                       |
| `onChange(listener)` | Called when a report changes the problems; an edit only moves them        |

`useProblemCounts(language)` reads `counts()` in a component as `ProblemCounts` and rerenders when it changes; `null` gives zeros.

```tsx
function StatusBar({ language }: { language: EditorLanguage | null }) {
    const counts = useProblemCounts(language);

    return <span>{counts.error} errors, {counts.warning} warnings</span>;
}
```

## In the project

`project.problems` is a `ProjectProblems` store of every file's problems, for a problems panel. `subscribe` and `getSnapshot` fit `useSyncExternalStore`. A `ProblemFile` has a `path` and its `rows`; a `ProblemRow` has the `diagnostic` and the `server` that reported it. Rows go worst first, then in file order, and files by path. The store leaves out hints.

```tsx
const { problems } = project;
const files = useSyncExternalStore(problems.subscribeFrame, problems.getSnapshot);
const counts = useSyncExternalStore(problems.subscribeFrame, problems.getCounts); // { error, warning, info }

const filter = useMemo(() => problemFilter({ text, hidden }), [text, hidden]);
const shown = filter(files);
```

A check of a whole project reports file by file. `subscribe` tells of every report, `subscribeFrame` at most once a frame. `getCounts()` keeps the totals up with each report; `countsOf(files)` counts a list of your own. A file no report changed stays the same object in the next snapshot, so a memoized component per file draws only what changed.

`problemFilter(query)` narrows a snapshot by a `ProblemQuery`: `text`, looked for in the messages and the paths, and `hidden`, a set of `error`, `warning` and `info`. It remembers each file, so keep one filter while the query stays the same.

Without a `problemSource` on the [host](/editor-react/project#languagehost), the reports come from the service's diagnostics. A `problemSource` is a `ProblemSource`: it passes every `ProblemReport` (`path`, `server`, `diagnostics`) to its listener and returns its stop function. Use it to report files no editor holds. A report replaces the earlier one of that server for that file. `serviceProblems(service, pathOf)` is the default source, and `new ProjectProblems(source)` builds a store outside a project.

```ts
const project = new ProjectLanguage(service, {
    folder,
    problemSource: (listener) => backend.onDiagnostics((event) => listener({ path: event.path, server: event.server, diagnostics: event.diagnostics }))
});
```

`project.pullWorkspaceProblems(uri)` asks a server for the problems of every file it knows; see [the project](/editor-react/language-features#the-project).
