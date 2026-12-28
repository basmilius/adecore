import { Icon, Tooltip } from '@adecore/ui';
import clsx from 'clsx';
import { CircleDot, GitPullRequest } from 'lucide-react';
import { Children, isValidElement, type ReactNode } from 'react';
import { MENTION_TONE, TOKEN_ICON, TOKEN_IN_MESSAGE } from './chips';
import { repoLinkWords, type RepoLink } from './repo-link';

/* The text of what a link holds, also while each of its words fades in inside an element of its own. */
export function linkText(children: ReactNode): string {
    return Children.toArray(children)
        .map((child) =>
            typeof child === 'string' || typeof child === 'number'
                ? String(child)
                : isValidElement<{ children?: ReactNode }>(child)
                  ? linkText(child.props.children)
                  : ''
        )
        .join('');
}

/*
 * A pull request or an issue as a chip. The number comes from the address, so the words of a link cannot name
 * another one than it opens; words that say more stand before it. With `onOpen` the host opens the address, and
 * without it the chip is a link the browser follows.
 */
export function RepoChip({ link, url, text, onOpen }: { link: RepoLink; url: string; text: string; onOpen?: () => void }) {
    const words = repoLinkWords(link, text);
    const look = clsx(TOKEN_IN_MESSAGE, MENTION_TONE, 'no-underline hover:underline');

    const face = (
        <>
            <Icon icon={link.kind === 'pull' ? GitPullRequest : CircleDot} size={14} className={TOKEN_ICON} />
            {words !== null && `${words} `}
            <span className={clsx(words !== null && 'opacity-70')}>{link.label}</span>
        </>
    );

    return (
        <Tooltip label={url}>
            {onOpen === undefined ? (
                <a href={url} target="_blank" rel="noreferrer" className={look} data-repo-link={link.kind}>
                    {face}
                </a>
            ) : (
                <button type="button" className={clsx(look, 'inline cursor-pointer select-text text-left')} data-repo-link={link.kind} onClick={onOpen}>
                    {face}
                </button>
            )}
        </Tooltip>
    );
}
