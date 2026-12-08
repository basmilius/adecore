import { Icon, PointerDragLayer, useDropTarget, usePointerDrag } from '@adecore/ui';
import { FileText, Folder } from 'lucide-react';
import { useState } from 'react';

const NOTE = 'note';

interface Note {
    readonly id: string;
    readonly title: string;
    readonly done: boolean;
}

const NOTES: Note[] = [
    { id: 'standup', title: 'Notes from the standup', done: true },
    { id: 'release', title: 'Release checklist', done: false },
    { id: 'review', title: 'Review of the parser', done: true }
];

function NoteRow({ note }: { note: Note }) {
    const handlers = usePointerDrag<Note>({
        kind: NOTE,
        payload: () => note,
        preview: (dragged) => <div className="rounded-md border border-border bg-surface px-2 py-1 text-xs text-text">{dragged.title}</div>
    });

    return (
        <div {...handlers} className="flex cursor-grab items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text select-none hover:bg-surface-hover">
            <Icon icon={FileText} size={14} className="text-text-muted" />
            {note.title}
        </div>
    );
}

function FolderRow({ name, accepts, onDrop }: { name: string; accepts(note: Note): boolean; onDrop(note: Note): void }) {
    const target = useDropTarget<Note>({ kind: NOTE, accepts, onDrop });

    return (
        <div
            ref={target.ref}
            className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text ${target.over ? 'bg-surface-active ring-2 ring-accent ring-inset' : ''}`}
        >
            <Icon icon={Folder} size={14} className="text-text-muted" />
            {name}
        </div>
    );
}

export default function PointerDragDemo() {
    const [moved, setMoved] = useState<string | null>(null);

    return (
        <div className="grid w-full max-w-lg grid-cols-2 gap-3">
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-1">
                {NOTES.map((note) => (
                    <NoteRow key={note.id} note={note} />
                ))}
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-1">
                <FolderRow name="Drafts" accepts={() => true} onDrop={(note) => setMoved(`${note.title} went to Drafts`)} />
                <FolderRow name="Archive (done only)" accepts={(note) => note.done} onDrop={(note) => setMoved(`${note.title} went to Archive`)} />
            </div>
            <p className="col-span-2 text-xs text-text-muted">{moved ?? 'Drag a note onto a folder.'}</p>
            <PointerDragLayer />
        </div>
    );
}
