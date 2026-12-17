/*
 * What the tests of the composer's pills share: a draft written the way a person reads it, on an
 * editor without a view. Named as a test so the package does not ship it; it holds none.
 */

import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { redo, undo } from '@codemirror/commands';
import { EditorState, Transaction, type Extension, type TransactionSpec } from '@codemirror/state';
import { placeholderOf, uploadKey, type ImageRef } from '../../image-refs';
import { composerEditorExtensions } from './editor';
import { externalChange, imagesOf, pillsOf, setImages } from './image-field';

export function upload(name: string, mime = 'image/png'): ChatAttachmentUpload {
    return { name, mime, data: 'AAAA' };
}

/* A draft written the way a person reads it: `{a}` is a pill of the upload under that letter. */
export function parse(template: string, uploads: Record<string, ChatAttachmentUpload>): { text: string; refs: ImageRef[] } {
    const refs: ImageRef[] = [];
    let text = '';
    let cursor = 0;

    for (const match of template.matchAll(/\{(\w+)\}/g)) {
        const placeholder = placeholderOf(uploads[match[1]!]!);

        text += template.slice(cursor, match.index);
        refs.push({ from: text.length, to: text.length + placeholder.length, key: uploadKey(uploads[match[1]!]!) });
        text += placeholder;
        cursor = match.index + match[0].length;
    }

    return { text: text + template.slice(cursor), refs };
}

/* A composer editor's state that holds these files and ranges, the way a draft read from storage reaches it. */
export function stateWith(doc: string, uploads: readonly ChatAttachmentUpload[], refs: readonly ImageRef[], extensions: Extension = []): EditorState {
    const state = EditorState.create({ doc, extensions: [composerEditorExtensions(), extensions] });

    return state.update({
        effects: setImages.of({ uploads, refs, fresh: true, replaced: true }),
        annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
    }).state;
}

/* An editor without a view: the state, and the commands of the history run on it. */
export class Draft {
    state: EditorState;
    readonly uploads: Record<string, ChatAttachmentUpload>;

    constructor(template: string, uploads: Record<string, ChatAttachmentUpload>, loose: ChatAttachmentUpload[] = [], extensions: Extension = []) {
        const { text, refs } = parse(template, uploads);
        this.uploads = uploads;
        this.state = stateWith(text, [...Object.values(uploads), ...loose], refs, extensions);
    }

    apply(spec: TransactionSpec): this {
        this.state = this.state.update(spec).state;

        return this;
    }

    /* Deletes what a person would with the selection on `from` to `to`. */
    remove(from: number, to: number): this {
        return this.apply({ changes: { from, to }, userEvent: 'delete' });
    }

    type(at: number, text: string): this {
        return this.apply({ changes: { from: at, insert: text }, userEvent: 'input.type' });
    }

    undo(): boolean {
        return undo({ state: this.state, dispatch: (tr: Transaction) => void (this.state = tr.state) });
    }

    redo(): boolean {
        return redo({ state: this.state, dispatch: (tr: Transaction) => void (this.state = tr.state) });
    }

    /* The draft as a person reads it, each pill under the letter of its upload and its number. */
    read(): string {
        const names = new Map(Object.entries(this.uploads).map(([name, file]) => [uploadKey(file), name]));
        const text = this.state.doc.toString();
        let out = '';
        let cursor = 0;

        for (const pill of pillsOf(this.state)) {
            out += `${text.slice(cursor, pill.from)}{${names.get(pill.key)}${pill.n}}`;
            cursor = pill.to;
        }

        return out + text.slice(cursor);
    }

    files(): string[] {
        return imagesOf(this.state).uploads.map((file) => file.name);
    }

    at(pill: number): ImageRef {
        return imagesOf(this.state).refs[pill]!;
    }
}
