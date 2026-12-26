import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { mountReply } from './mounted-reply.fixture.test';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

test('a block with an error still shows the person its note', async () => {
    const view = await mountReply('<Timeline><Event at="15:41:55">Deployed</Event><Widget>Odd</Widget></Timeline>');

    try {
        expect(view.blocks[0]!.diagnostics.some((diagnostic) => diagnostic.severity !== 'warning')).toBe(true);
        expect(view.element.querySelector('[aria-expanded]')).not.toBeNull();
    } finally {
        await view.unmount();
    }
});

test('an event written with time instead of at draws as a timeline row and shows the person no note', async () => {
    const view = await mountReply('<Timeline><Event time="14:30" tone="info">Rolled back</Event><Event time="14:45">Recovered</Event></Timeline>');

    try {
        expect(view.blocks[0]!.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity])).toEqual([
            ['renamed_prop', 'warning'],
            ['renamed_prop', 'warning']
        ]);

        const { element } = view;
        expect(element.textContent).not.toContain('Could not show this part');
        const rows = [...element.querySelectorAll('li[aria-label]')];
        expect(rows).toHaveLength(2);
        expect(rows[0].querySelector('time')).not.toBeNull();
        expect(rows[0].textContent).toContain('Rolled back');
        expect(rows[1].textContent).toContain('Recovered');
        expect(element.querySelector('[aria-expanded]')).toBeNull();
        expect(element.textContent).not.toContain('renamed_prop');
    } finally {
        await view.unmount();
    }
});
