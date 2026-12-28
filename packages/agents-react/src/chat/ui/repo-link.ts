/* A pull request or an issue on GitHub, read from its address alone. */
export interface RepoLink {
    kind: 'pull' | 'issue';
    repo: string;
    number: string;
    /* The repository and the number, which is what a chip shows whatever the text of the link says. */
    label: string;
}

const REPO_URL = /^https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/(\d{1,10})(?=[/?#]|$)/i;

/* The address a browser would open, so a path that climbs out of the repository names no pull request. */
function resolved(url: string): string {
    return URL.canParse(url) ? new URL(url).href : '';
}

export function repoLink(url: string): RepoLink | null {
    const [, , repo, path, number] = REPO_URL.exec(resolved(url)) ?? [];

    if (repo === undefined || path === undefined || number === undefined) {
        return null;
    }

    return { kind: path.toLowerCase() === 'pull' ? 'pull' : 'issue', repo, number, label: `${repo}#${number}` };
}

/*
 * The words of a link that say more than the chip does, or null for an address, a number or the name of the
 * repository in any of the ways people write one.
 */
export function repoLinkWords(link: RepoLink, text: string): string | null {
    const words = text.replace(/\s+/g, ' ').trim();

    if (words === '' || /^(?:https?:\/\/)?(?:www\.)?github\.com\/\S*$/i.test(words)) {
        return null;
    }

    const named = /^(?:(?:pr|pull request|pull|issue)\s*)?(?:[\w.-]+\/)?(?:[\w.-]+)?\s*#?(\d+)$/i.exec(words);

    return named?.[1] === link.number ? null : words;
}
