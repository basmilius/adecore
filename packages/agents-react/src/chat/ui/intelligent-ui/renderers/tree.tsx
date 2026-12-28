import type { UiProps } from '@adecore/intelligent-ui';
import { FileIcon, Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Folder, FolderOpen } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { LineChevron } from '../../rows/Line';
import { useBlockLocal } from '../block-local';
import { uiBaseName, uiLinkAction } from '../link-action';
import { uiNodeLabel } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_TEXT } from '../tones';

const ROW = 'flex min-h-6.5 min-w-0 items-center gap-2';

/* Nested lists, so a screen reader hears the depth and the count without a tree's own keyboard model. */
export function TreeRenderer({ children }: UiRendererProps<UiProps<'Tree'>>) {
    const { t } = useTranslation('agent-chat');

    return (
        <ul aria-label={t('blocks.tree.label')} className="chat-ui-nodes -my-1 flex flex-col">
            {children}
        </ul>
    );
}

/* Open unless `open` says closed, read on every draw since the tag may still be streaming in; what a person folds stays folded as long as the page lasts. */
export function BranchRenderer({ node, children, context }: UiRendererProps<UiProps<'Branch'>>) {
    const [chosen, setChosen] = useBlockLocal<boolean | null>(context, node.id, () => null);
    const open = chosen ?? node.props.open !== false;
    const contentId = useId();

    return (
        <li className="flex min-w-0 flex-col">
            <button
                type="button"
                aria-expanded={open}
                aria-controls={contentId}
                className={clsx(ROW, 'group/line -mx-1.5 rounded-md px-1.5 text-left text-text hover:bg-surface-hover')}
                onClick={() => setChosen(!open)}
            >
                <LineChevron open={open} />
                <Icon icon={open ? FolderOpen : Folder} size={14} className="shrink-0 text-text-muted" />
                <span className="min-w-0 truncate">{node.props.label}</span>
            </button>
            <ul id={contentId} hidden={!open} className="chat-ui-nodes flex flex-col pl-5">
                {children}
            </ul>
        </li>
    );
}

/*
 * Named by its children, or by its file without them. With a path the host can open, the name opens it
 * as a File link does; one it cannot stays the same text, since a tree shows a structure before it links.
 * The tone colors the detail, which says what is up with the leaf, and the name only where there is none.
 */
export function LeafRenderer({ node, children, context }: UiRendererProps<UiProps<'Leaf'>>) {
    const { t } = useTranslation('agent-chat');
    const { path, detail, tone } = node.props;
    const written = uiNodeLabel(node) !== '';
    const name = written ? children : path === undefined ? null : uiBaseName(path);
    const open = path === undefined ? null : uiLinkAction(t, { type: 'File', path }, context).open;
    const described = detail !== undefined && detail !== '';
    const look = clsx('min-w-0 truncate', tone === undefined || described ? 'text-text' : UI_TONE_TEXT[tone]);

    return (
        <li className={clsx(ROW, 'pl-5')}>
            {path === undefined ? (
                <span aria-hidden className="grid size-3.5 shrink-0 place-items-center">
                    <span className="size-1 rounded-full bg-text-faint" />
                </span>
            ) : (
                <FileIcon path={path} size={14} className="shrink-0" />
            )}
            {open === null ? (
                <span className={look}>{name}</span>
            ) : (
                <button type="button" className={clsx(look, 'rounded-sm text-left hover:underline')} onClick={open}>
                    {name}
                </button>
            )}
            {tone !== undefined && tone !== 'neutral' && <span className="sr-only">{t(`blocks.event.tone.${tone}`)}</span>}
            {described && <span className={clsx('max-w-1/2 shrink-0 truncate', UI_TONE_TEXT[tone ?? 'neutral'])}>{detail}</span>}
        </li>
    );
}
