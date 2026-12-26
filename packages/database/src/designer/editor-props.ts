import type { Ref } from 'react';
import type { Dialect, TableDraft } from '../ddl/index.ts';

export interface EditorProps {
    draft: TableDraft;
    /* Nothing can be edited, such as on a connection that is read only. */
    disabled: boolean;
    onChange(draft: TableDraft): void;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

export interface DialectEditorProps extends EditorProps {
    dialect: Dialect;
}
