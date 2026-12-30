import type { UiProps } from '@adecore/intelligent-ui';
import clsx from 'clsx';
import { createContext, useContext } from 'react';
import { CHIP_IN_MESSAGE, REFERENCE_TONE } from '../../chips';
import { uiNodeLabel } from '../node-text';
import type { UiProject, UiRendererProps } from '../render-context';
import { UI_ROW, UI_ROWS } from './rows';

/* A longer text reads better under the name than in what is left of the line beside it. */
const MAX_BESIDE = 48;

/* How the list around a Project draws it; null for one that stands in text. */
const ProjectsLayoutContext = createContext<'rows' | 'labels' | null>(null);

export function ProjectsRenderer({ node, children }: UiRendererProps<UiProps<'Projects'>>) {
    const layout = node.props.layout ?? (node.children.some((child) => uiNodeLabel(child).length > MAX_BESIDE) ? 'labels' : 'rows');

    return (
        <ProjectsLayoutContext value={layout}>
            <ul className={UI_ROWS}>{children}</ul>
        </ProjectsLayoutContext>
    );
}

/* The name of a project, which opens it where the host can. */
function ProjectName({ name, project, className }: { name: string; project: UiProject | null; className: string }) {
    const { open } = project ?? {};

    return open === undefined ? (
        <span className={className}>{name}</span>
    ) : (
        <button type="button" className={clsx(className, 'text-left hover:underline')} onClick={open}>
            {name}
        </button>
    );
}

/* A project as a chip, in a sentence or at the end of a row; plain words for one the host does not know. */
export function ProjectChip({ name, project }: { name: string; project: UiProject | null }) {
    if (project === null) {
        return <span className="text-text-muted">{name}</span>;
    }

    const face = (
        <>
            {/* Without a baseline of its own, or a mark that is a letter would lower the chip in its line. */}
            {project.mark !== undefined && <span className="flex shrink-0 contain-layout">{project.mark}</span>}
            <span className="truncate">{name}</span>
        </>
    );

    return project.open === undefined ? (
        <span className={clsx(CHIP_IN_MESSAGE, REFERENCE_TONE)}>{face}</span>
    ) : (
        <button type="button" className={clsx(CHIP_IN_MESSAGE, REFERENCE_TONE, 'hover:underline')} onClick={project.open}>
            {face}
        </button>
    );
}

export function ProjectRenderer({ node, children, context }: UiRendererProps<UiProps<'Project'>>) {
    const layout = useContext(ProjectsLayoutContext);
    const { id } = node.props;
    const project = context.project?.(id) ?? null;
    const name = project?.name ?? node.props.name ?? id;
    const said = uiNodeLabel(node) !== '';

    if (layout === 'rows') {
        return (
            <li className={clsx(UI_ROW, 'flex items-baseline gap-2')}>
                <span aria-hidden className="size-1.5 shrink-0 self-center rounded-full bg-text-faint" style={{ backgroundColor: project?.color }} />
                <ProjectName name={name} project={project} className="w-24 shrink-0 wrap-break-word font-medium text-text" />
                <span className="min-w-0 grow wrap-break-word text-text-muted">{children}</span>
            </li>
        );
    }

    if (layout === 'labels') {
        return (
            <li className={clsx(UI_ROW, 'flex flex-col gap-0.5')}>
                <span className="flex min-w-0 items-center gap-1.5">
                    {project?.mark}
                    <ProjectName name={name} project={project} className="min-w-0 truncate text-text-muted" />
                </span>
                {said && <span className="min-w-0 wrap-break-word text-text">{children}</span>}
            </li>
        );
    }

    const chip = <ProjectChip name={name} project={project} />;

    return said ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            {chip}
            <span className="min-w-0 wrap-break-word text-text-muted">{children}</span>
        </div>
    ) : (
        chip
    );
}
