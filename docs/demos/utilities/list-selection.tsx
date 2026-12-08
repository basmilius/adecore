import {
    extendInList,
    isApplePlatform,
    ListRow,
    matchesShortcut,
    NO_LIST_SELECTION,
    selectAllInList,
    selectInList,
    selectionGestureOf,
    shortcut,
    type ListSelection
} from '@adecore/ui';
import { useState, type KeyboardEvent, type MouseEvent } from 'react';

const SELECT_ALL = shortcut('Mod+A');

const MESSAGES = [
    { id: 'invoice', subject: 'Your invoice for November' },
    { id: 'standup', subject: 'Notes from the standup' },
    { id: 'release', subject: 'Release 2.4 is out' },
    { id: 'review', subject: 'Review requested on the parser' },
    { id: 'lunch', subject: 'Lunch on Friday?' }
];

const ORDER = MESSAGES.map((message) => message.id);

export default function ListSelectionDemo() {
    const [selection, setSelection] = useState<ListSelection>(NO_LIST_SELECTION);
    const [focus, setFocus] = useState<string | null>(null);

    const pick = (id: string, event: MouseEvent) => {
        setSelection(selectInList(ORDER, selection, id, selectionGestureOf(event, isApplePlatform())));
        setFocus(id);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
        if (matchesShortcut(SELECT_ALL, event, isApplePlatform())) {
            event.preventDefault();
            setSelection(selectAllInList(ORDER, selection));

            return;
        }

        if (!event.shiftKey || focus === null || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
            return;
        }

        event.preventDefault();

        const next = extendInList(ORDER, selection, focus, event.key === 'ArrowUp' ? -1 : 1);

        setSelection(next.selection);
        setFocus(next.focus);
    };

    return (
        <div className="flex w-full max-w-md flex-col gap-2">
            <div
                role="listbox"
                aria-label="Messages"
                aria-multiselectable
                tabIndex={0}
                onKeyDown={handleKeyDown}
                className="flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-1 select-none"
            >
                {MESSAGES.map((message) => (
                    <ListRow
                        key={message.id}
                        role="option"
                        variant="inset"
                        selected={selection.keys.includes(message.id)}
                        className="text-sm text-text"
                        onClick={(event) => pick(message.id, event)}
                    >
                        {message.subject}
                    </ListRow>
                ))}
            </div>
            <p className="text-xs text-text-muted">{selection.keys.length} selected</p>
        </div>
    );
}
