import { expect, test } from 'bun:test';
import { atLeast, olderThan } from './version.ts';

test('only a version that certainly is the floor or newer is at least it', () => {
    for (const version of ['1.0.45', '1.0.46', '1.1.0', '2.0.0', '1.0.45+5', '1.0.45 (stable)', '1.0.46-alpha.1']) {
        expect([version, atLeast(version, '1.0.45')]).toEqual([version, true]);
    }

    for (const version of ['1.0.44', '0.9.99', '1.0.45-alpha.1', '1.0.45rc1', '1.0', '', 'dev', 'nightly 2026.12.29', 'grok 1.0.45']) {
        expect([version, atLeast(version, '1.0.45')]).toEqual([version, false]);
    }
});

test('a version is older only when it says so', () => {
    expect(olderThan('1.0.44', '1.0.45')).toBe(true);
    expect(olderThan('grok 1.0.44', '1.0.45')).toBe(true);

    for (const version of ['1.0.45', '1.0.45-alpha.1', '1.0.46', '1.0', 'dev', '']) {
        expect([version, olderThan(version, '1.0.45')]).toEqual([version, false]);
    }
});
