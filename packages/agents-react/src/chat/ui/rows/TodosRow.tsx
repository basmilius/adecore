import { Icon, Spinner } from '@adecore/ui';
import clsx from 'clsx';
import { ChevronRight, Circle, CircleCheck, CirclePause, ListTodo, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TodoItem } from '../../../host/timeline-row';
import { shortTodos } from '../../logic/todos';
import { useOpenForFind } from '../find-reveal';
import { ROW_GUTTER } from '../icons';
import { LineChevron } from './Line';
import { CARD_FRAME, CARD_HEAD, LINE_NAME, LINE_QUIET, LINE_SIDE } from './line-look';

type Mark = TodoItem['state'] | 'paused';

// A still spinner would read as work, so a turn that stopped halfway shows a pause.
const MARKS: Record<Exclude<Mark, 'active'>, LucideIcon> = { open: Circle, paused: CirclePause, done: CircleCheck };

function TodoLine({ todo, running }: { todo: TodoItem; running: boolean }) {
    const { t } = useTranslation('agent-chat');
    const mark: Mark = todo.state === 'active' && !running ? 'paused' : todo.state;

    return (
        <li className="relative flex gap-2 px-3 py-1 text-xs">
            <span className={ROW_GUTTER}>
                {mark === 'active' ? <Spinner size={12} className="text-status-running" /> : <Icon icon={MARKS[mark]} size={12} className="text-text-faint" />}
                <span className="sr-only">{t(`rows.todos.state.${mark}`)}</span>
            </span>
            <span data-find-field="output" className={clsx('min-w-0 wrap-anywhere select-text', todo.state === 'done' ? 'text-text-muted' : 'text-text')}>
                {todo.text}
            </span>
        </li>
    );
}

function FoldLine({ children, onOpen }: { children: ReactNode; onOpen(): void }) {
    return (
        <li>
            <button
                type="button"
                className="flex w-full gap-2 px-3 py-1 text-left text-xs text-text-muted tabular-nums hover:bg-surface-hover"
                onClick={onOpen}
            >
                <span className={ROW_GUTTER}>
                    <Icon icon={ChevronRight} size={12} />
                </span>
                {children}
            </button>
        </li>
    );
}

function TodoLines({ id, todos, running }: { id: string | undefined; todos: readonly TodoItem[]; running: boolean }) {
    const { t } = useTranslation('agent-chat');
    const [whole, setWhole] = useState(false);
    const short = whole ? null : shortTodos(todos);
    const open = (): void => setWhole(true);
    useOpenForFind(id ?? '', 'output', setWhole);

    return (
        <ul className="pb-2">
            {short !== null && short.done > 0 && <FoldLine onOpen={open}>{t('rows.todos.done', { count: short.done })}</FoldLine>}
            {(short?.shown ?? todos).map((todo, index) => (
                <TodoLine key={index} todo={todo} running={running} />
            ))}
            {short !== null && short.more > 0 && <FoldLine onOpen={open}>{t('rows.todos.more', { count: short.more })}</FoldLine>}
        </ul>
    );
}

interface TodosRowProps {
    /* The call that began the list, by item id, which a find goes by; a list outside a thread leaves it out. */
    id?: string | undefined;
    todos: readonly TodoItem[];
    /* Whether the turn still runs, so the step the agent is on spins. */
    running: boolean;
    expanded: boolean;
    onToggle(): void;
}

/* The to-do list the agent keeps for itself during a turn, as a card that follows every change. */
export function TodosRow({ id, todos, running, expanded, onToggle }: TodosRowProps) {
    const { t } = useTranslation('agent-chat');
    const done = todos.filter((todo) => todo.state === 'done').length;
    const active = todos.find((todo) => todo.state === 'active');

    return (
        <div data-find-item={id} className={clsx(CARD_FRAME, 'mb-3')}>
            <button type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={expanded} onClick={onToggle}>
                <span className={ROW_GUTTER}>
                    <Icon icon={ListTodo} size={12} />
                </span>
                <span className="flex min-w-0 grow items-baseline gap-2">
                    <span className={LINE_NAME}>{t('rows.todos.title')}</span>
                    {!expanded && active !== undefined && <span className={LINE_QUIET}>{active.text}</span>}
                </span>
                <span className={LINE_SIDE}>{t('rows.todos.progress', { done, total: todos.length })}</span>
                <LineChevron open={expanded} />
            </button>
            {expanded && <TodoLines id={id} todos={todos} running={running} />}
        </div>
    );
}
