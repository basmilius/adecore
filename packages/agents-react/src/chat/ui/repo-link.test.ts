import { expect, test } from 'bun:test';
import { repoLink, repoLinkWords } from './repo-link';

test('reads the repository and the number of a pull request or an issue from the address alone', () => {
    expect(repoLink('https://github.com/sam/weather-station/pull/222')).toMatchObject({ kind: 'pull', number: '222', label: 'weather-station#222' });
    expect(repoLink('https://github.com/sam/weather-station/issues/218#issuecomment-1')).toMatchObject({ kind: 'issue', label: 'weather-station#218' });
    expect(repoLink('https://github.com/sam/weather-station/pull/222/files')).toMatchObject({ kind: 'pull', number: '222' });
});

test('keeps the words of a link only when they say more than the chip, and a number that is not its own', () => {
    const link = repoLink('https://github.com/sam/weather-station/pull/222')!;

    for (const text of ['#222', 'PR #222', 'sam/weather-station#222', 'https://github.com/sam/weather-station/pull/222', ' ']) {
        expect(repoLinkWords(link, text), text).toBeNull();
    }

    expect(repoLinkWords(link, 'the retry fix')).toBe('the retry fix');
    expect(repoLinkWords(link, '#1')).toBe('#1');
});

test('is nothing for an address that only looks like one', () => {
    for (const url of [
        'https://github.com/sam/weather-station',
        'https://github.com/sam/weather-station/pull/new',
        'https://github.com/sam/weather-station/pull/222/../../../../other/page',
        'https://github.com.example.com/sam/weather-station/pull/222',
        'https://example.com/github.com/sam/weather-station/pull/222',
        '#222',
        'not an address'
    ]) {
        expect(repoLink(url), url).toBeNull();
    }
});
