import { describe, expect, test } from 'bun:test';
import { act } from 'react';
import * as Menu from './menu/index.parts.ts';
import { testPage } from './render.fixture.test.tsx';
import { SplitButton } from './SplitButton.tsx';

describe('a split button in use', () => {
    const { container, render } = testPage();

    test('runs the action from one half and opens the menu from the other', async () => {
        const ran: string[] = [];

        await render(
            <SplitButton menuLabel="More" onClick={() => ran.push('commit')} menu={<Menu.Item onClick={() => ran.push('push')}>Commit and push</Menu.Item>}>
                Commit
            </SplitButton>
        );

        const [action, chevron] = [...container.querySelectorAll('button')];
        await act(async () => action!.click());
        expect(ran).toEqual(['commit']);
        expect(document.body.textContent).not.toContain('Commit and push');

        await act(async () => chevron!.click());
        expect(chevron!.getAttribute('aria-expanded')).toBe('true');
        const item = [...document.querySelectorAll('[role="menuitem"]')].find((element) => element.textContent === 'Commit and push') as HTMLElement;
        await act(async () => item.click());
        expect(ran).toEqual(['commit', 'push']);
    });
});
