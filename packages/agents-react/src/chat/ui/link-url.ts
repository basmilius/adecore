import { defaultUrlTransform, type UrlTransform } from 'react-markdown';

/*
 * The targets that name a file and read as a scheme of their own: a `file:` URL of this computer, a
 * drive letter, and a file name followed by a line. Markdown has percent-encoded a backslash by now.
 */
const FILE_HREF = /^(?:file:\/\/(?:localhost)?\/|[a-z]:(?:\/|\\|%5c)|[^/\\?#:]*\.[a-z0-9]+:\d+(?:[:-]\d+)*$)/i;

// Markdown also encodes the brackets around an IPv6 host, which leaves no valid URL.
const ENCODED_IPV6_HOST = /^([a-z][a-z0-9+.-]*:\/\/(?:[^/?#@]*@)?)%5B([0-9a-f.]*:[0-9a-f:.]*(?:%25[\w.~-]+)?)%5D(?=[:/?#]|$)/i;

export function isFileHref(href: string): boolean {
    return FILE_HREF.test(href);
}

export const webUrlTransform: UrlTransform = (url) => defaultUrlTransform(url.replace(ENCODED_IPV6_HOST, '$1[$2]'));

/* Also keeps the file forms of a link, for text whose links may open a file. Such a target never goes on an anchor. */
export const fileUrlTransform: UrlTransform = (url, key, node) => {
    if (node.tagName === 'a' && key === 'href' && isFileHref(url)) {
        return url;
    }

    return webUrlTransform(url, key, node);
};
