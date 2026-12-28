import type { UiProps } from '@adecore/intelligent-ui';
import { FileIcon, Icon, Tooltip } from '@adecore/ui';
import clsx from 'clsx';
import { FileDiff, GitCommitHorizontal, Link, SquareDashed } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CHIP_IN_MESSAGE, MENTION_TONE, REFERENCE_TONE } from '../../chips';
import { repoLink } from '../../repo-link';
import { RepoChip } from '../../RepoChip';
import { UI_PLAIN_LINK, uiBaseName, uiPlainLinkReason } from '../link-action';
import { uiUrlDomain } from '../node-text';
import type { UiLink, UiLinkTarget, UiRenderContext, UiRendererProps } from '../render-context';

/* The states of a node that stand in words beside its chip. */
const NODE_STATUS = ['running', 'needsYou', 'done'] as const;

function nodeStatus(link: UiLink): (typeof NODE_STATUS)[number] | null {
    return NODE_STATUS.find((status) => status === link.status) ?? null;
}

function plainText(target: UiLinkTarget, link: UiLink): string {
    switch (target.type) {
        case 'File':
            return target.line === undefined ? target.path : `${target.path}:${target.line}`;
        case 'Diff':
            return target.path;
        case 'Commit':
            return target.sha.slice(0, 7);
        case 'Node':
            return link.label ?? target.id;
    }
}

function chipFace(target: UiLinkTarget, link: UiLink): { face: ReactNode; hint: string | null } {
    switch (target.type) {
        case 'File':
            return {
                face: (
                    <>
                        <FileIcon path={target.path} size={14} />
                        <span className="truncate">{uiBaseName(target.path)}</span>
                        {target.line !== undefined && <span className="opacity-70">:{target.line}</span>}
                    </>
                ),
                hint: target.line === undefined ? target.path : `${target.path}:${target.line}`
            };
        case 'Diff':
            return {
                face: (
                    <>
                        <Icon icon={FileDiff} size={12} />
                        <span className="truncate">{uiBaseName(target.path)}</span>
                    </>
                ),
                hint: target.path
            };
        case 'Commit':
            return {
                face: (
                    <>
                        <Icon icon={GitCommitHorizontal} size={12} />
                        <span className="tabular-nums">{target.sha.slice(0, 7)}</span>
                    </>
                ),
                hint: link.label ?? target.sha
            };
        case 'Node':
            return {
                face: (
                    <>
                        <Icon icon={SquareDashed} size={12} />
                        <span className="truncate">{link.label ?? target.id}</span>
                    </>
                ),
                hint: null
            };
    }
}

/*
 * A resource of the host as a chip, with the look a mention has in a message; a node is neutral, as a `#` is there,
 * and what it is doing stands beside it. The host says whether it can open the target; one it cannot, outside the
 * project or gone, stays mono text with the reason in a tooltip. A chip fades in, since a link reads as text until
 * the host checked it.
 */
export function UiLinkChip({
    target,
    context,
    refused
}: {
    target: UiLinkTarget;
    context: UiRenderContext;
    /* Why the link stays text whatever the host says of its target, such as an open Diff the host would not read. */
    refused?: string;
}) {
    const { t } = useTranslation('agent-chat');
    const link = refused === undefined ? (context.link?.(target) ?? UI_PLAIN_LINK) : UI_PLAIN_LINK;

    if (link.state === 'plain') {
        const reason = refused ?? uiPlainLinkReason(t, link, context);

        // Focusable only with a reason, so a keyboard reaches the tooltip.
        const text = (
            <span tabIndex={reason === null ? undefined : 0} className="font-mono text-code break-all text-text-muted">
                {plainText(target, link)}
            </span>
        );

        return reason === null ? text : <Tooltip label={reason}>{text}</Tooltip>;
    }

    const { face, hint } = chipFace(target, link);
    const { openLink } = context;
    const status = target.type === 'Node' ? nodeStatus(link) : null;
    const look = clsx(CHIP_IN_MESSAGE, target.type === 'Node' ? REFERENCE_TONE : MENTION_TONE, 'transition-opacity duration-120 starting:opacity-0');

    const chip =
        openLink === undefined ? (
            <span className={look}>{face}</span>
        ) : (
            <button type="button" className={clsx(look, 'hover:underline')} onClick={() => openLink(target)}>
                {face}
            </button>
        );

    return (
        <>
            {hint === null ? chip : <Tooltip label={hint}>{chip}</Tooltip>}
            {status !== null && <span className="ml-1.5 text-2xs text-text-muted">{t(`blocks.node.status.${status}`)}</span>}
        </>
    );
}

/* A link with children is a row: the chip and what the agent says about it. */
export function LinkRow({ target, context, described, children }: { target: UiLinkTarget; context: UiRenderContext; described: boolean; children: ReactNode }) {
    if (!described) {
        return <UiLinkChip target={target} context={context} />;
    }

    return <DescribedLink chip={<UiLinkChip target={target} context={context} />}>{children}</DescribedLink>;
}

function DescribedLink({ chip, children }: { chip: ReactNode; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="max-w-full min-w-0">{chip}</span>
            <span className="min-w-0 wrap-break-word text-text-muted">{children}</span>
        </div>
    );
}

/* A pull request or an issue by its address, which is all this knows of it: no state, and nothing is asked anywhere. */
export function RefRenderer({ node, children, context }: UiRendererProps<UiProps<'Ref'>>) {
    const { url } = node.props;
    const { openUrl } = context;
    const repo = repoLink(url);
    const domain = uiUrlDomain(url);

    const chip =
        repo !== null ? (
            <RepoChip link={repo} url={url} text="" onOpen={openUrl === undefined ? undefined : () => openUrl(url)} />
        ) : openUrl === undefined ? (
            domain
        ) : (
            <Tooltip label={url}>
                <button type="button" className={clsx(CHIP_IN_MESSAGE, MENTION_TONE, 'hover:underline')} onClick={() => openUrl(url)}>
                    <Icon icon={Link} size={12} />
                    <span className="truncate">{domain}</span>
                </button>
            </Tooltip>
        );

    return node.children.length === 0 ? chip : <DescribedLink chip={chip}>{children}</DescribedLink>;
}

export function FileRenderer({ node, children, context }: UiRendererProps<UiProps<'File'>>) {
    const { path, line } = node.props;

    return (
        <LinkRow target={{ type: 'File', path, line }} context={context} described={node.children.length > 0}>
            {children}
        </LinkRow>
    );
}

export function CommitRenderer({ node, children, context }: UiRendererProps<UiProps<'Commit'>>) {
    return (
        <LinkRow target={{ type: 'Commit', sha: node.props.sha }} context={context} described={node.children.length > 0}>
            {children}
        </LinkRow>
    );
}

export function NodeRenderer({ node, children, context }: UiRendererProps<UiProps<'Node'>>) {
    return (
        <LinkRow target={{ type: 'Node', id: node.props.id }} context={context} described={node.children.length > 0}>
            {children}
        </LinkRow>
    );
}
