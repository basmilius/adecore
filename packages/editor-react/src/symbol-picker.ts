import { StaleResultError, type Location } from '@adecore/lsp';
import { messageOf } from './error-message.ts';
import { KEY_PRIORITY } from './key-priority.ts';
import type { LanguageContext } from './language-context.ts';
import { basenameOf } from './paths.ts';
import { isShortcut } from './shortcut-keys.ts';
import { entriesOf, workspaceEntriesOf, type SymbolEntry, type WorkspaceEntry } from './symbol-picker-model.ts';

const TOAST_ID = 'language-symbols';

/*
 * Go to symbol: a picker over the symbols the language servers know in the file, filtered as it is typed.
 * A `#` in front searches the whole project and a `:` in front goes to a line. The picker answers to
 * its own input, so the editor only has to open it.
 */
export class SymbolPickerFeature {
    private readonly language: LanguageContext;

    constructor(language: LanguageContext) {
        this.language = language;

        const off = language.onKey((event) => {
            if (!isShortcut(this.language.shortcuts.goToSymbol, event)) {
                return false;
            }

            void this.open();

            return true;
        }, KEY_PRIORITY.symbolPicker);

        language.onDispose(() => {
            off();
            this.close();
        });
    }

    async open(): Promise<void> {
        const { uri, popups } = this.language;

        if (!this.language.service.supports('textDocument/documentSymbol', uri)) {
            this.language.project.host.notify?.({ id: TOAST_ID, kind: 'error', title: this.language.project.i18n.t('editor:language.symbols.unavailable') });

            return;
        }

        try {
            const entries = entriesOf(await this.language.service.documentSymbols(uri));
            popups.slot('symbols').set({ file: basenameOf(this.language.uri), entries });
        } catch (error) {
            this.fail(error);
        }
    }

    close(): void {
        if (this.language.popups.slot('symbols').get() !== null) {
            this.language.popups.slot('symbols').set(null);
            this.language.editor.focus();
        }
    }

    goTo(entry: SymbolEntry): void {
        this.close();
        this.language.jump({ line: entry.line, character: entry.character });
    }

    /* Puts the caret on a one-based line. */
    goToLine(line: number): void {
        this.close();
        this.language.jump({ line: line - 1, character: 0 });
    }

    /* The symbols of the project that answer to a name, which is a request to the server and so waits for a pause in the typing. */
    async search(text: string, signal: AbortSignal): Promise<WorkspaceEntry[]> {
        const { uri } = this.language;

        if (text === '' || !this.language.service.supports('workspace/symbol', uri)) {
            return [];
        }

        try {
            return workspaceEntriesOf(await this.language.service.workspaceSymbols(uri, text, { signal }));
        } catch (error) {
            if (!signal.aborted) {
                this.fail(error);
            }

            throw error;
        }
    }

    goToWorkspace(entry: WorkspaceEntry): void {
        this.close();
        const location: Location = { uri: entry.uri, range: { start: { line: entry.line, character: 0 }, end: { line: entry.line, character: 0 } } };
        this.language.goTo(location);
    }

    private fail(error: unknown): void {
        if (!(error instanceof StaleResultError)) {
            this.language.project.host.notify?.({
                id: TOAST_ID,
                kind: 'error',
                title: this.language.project.i18n.t('editor:language.symbols.failed', { message: messageOf(error) })
            });
        }
    }
}
