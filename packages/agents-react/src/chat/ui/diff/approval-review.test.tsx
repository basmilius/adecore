import { expect, test } from 'bun:test';
import { createSmartEditorEngine } from '@adecore/editor';
import editorWords from '@adecore/editor-react/locales/en';
import { FakeEditorEngine } from '@adecore/editor/fake';
import { press } from '@adecore/editor/testing';
import i18next from 'i18next';
import { act } from 'react';
import { PromptCard } from '../../prompts/ui/PromptCard';
import { ApprovalReview } from './ApprovalReview';
import { CODE, mounted, setHost } from './diff-harness.fixture.test';
import { reviewEntries } from './review-plan';
// Loaded up front: through the compile preload a lazy module lands only after the act that drew it.
import '../EditDiff';
import './EditorEditDiff';

const entries = reviewEntries(
    [],
    [
        { path: 'src/one.txt', before: 'old one', after: 'new one' },
        { path: 'src/one.txt', before: 'old two', after: 'new two' },
        { path: 'src/two.txt', before: 'old three', after: 'new three' }
    ]
);

test('a multiple-change approval mounts one editor and disposes it when switching files', async () => {
    await mounted(async (page, root) => {
        const engine = new FakeEditorEngine();
        setHost({ code: { ...CODE, editor: async () => engine } });
        await act(async () => root.render(<ApprovalReview entries={entries} maxHeight={176} />));
        const buttons = [...page.host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
        expect(buttons.map((button) => button.textContent)).toEqual(['one.txt (1/2)', 'one.txt (2/2)', 'two.txt']);
        expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
        expect(engine.editors).toHaveLength(1);
        expect(engine.last.getText()).toBe('old one\nnew one');
        const first = engine.last;
        await act(async () => buttons[1]!.click());
        expect(first.disposed).toBe(true);
        expect(engine.editors).toHaveLength(2);
        expect(engine.last.getText()).toBe('old two\nnew two');
        expect(page.host.querySelectorAll('[data-review-entry]')).toHaveLength(1);
        await act(async () => root.render(<ApprovalReview entries={[...entries]} maxHeight={480} />));
        expect(engine.editors).toHaveLength(2);
        expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true');
    });
});

test('the approval file toolbar follows card navigation and the editor hands approval keys to the primary action once', async () => {
    await mounted(async (page, root) => {
        const engine = createSmartEditorEngine({ tokenizer: async () => null, apple: false });
        setHost({ isApplePlatform: () => false, code: { ...CODE, editor: async () => engine } });
        let approvals = 0;

        await act(async () =>
            root.render(
                <PromptCard
                    kind="approval"
                    heading="Review"
                    busy={false}
                    notice={null}
                    error={null}
                    actions={
                        <button data-prompt-primary onClick={() => approvals++}>
                            Allow
                        </button>
                    }
                >
                    <ApprovalReview entries={entries} maxHeight={176} />
                </PromptCard>
            )
        );

        const buttons = [...page.host.querySelectorAll<HTMLButtonElement>('[aria-label="Changes to review"] button')];
        let focused = -1;

        buttons.forEach((button, index) => {
            button.focus = () => {
                focused = index;
            };
        });

        expect(press(page.window, buttons[0]!, 'ArrowRight')).toBe(true);
        expect(focused).toBe(1);
        press(page.window, buttons[1]!, 'End');
        expect(focused).toBe(2);
        press(page.window, buttons[2]!, 'Home');
        expect(focused).toBe(0);
        await act(async () => press(page.window, page.host.querySelector('textarea')!, 'Enter', { ctrlKey: true }));
        expect(approvals).toBe(1);
    });
});

test('an Edit approval draws its fragment without line numbers of its own and without a final newline mark', async () => {
    await mounted(async (page, root) => {
        const engine = createSmartEditorEngine({ tokenizer: async () => null, apple: false });
        setHost({ isApplePlatform: () => false, code: { ...CODE, editor: async () => engine } });
        const fragment = reviewEntries([], [{ path: 'notes.txt', before: 'two', after: 'TWO', fragment: true }]);
        const whole = reviewEntries([], [{ path: 'notes.txt', before: 'one\ntwo', after: 'one\nTWO' }]);

        i18next.addResourceBundle('en', 'editor', editorWords);

        try {
            await act(async () => root.render(<ApprovalReview entries={fragment} maxHeight={176} />));
            await act(async () => undefined);
            const shown = page.host.textContent ?? '';
            expect(shown).toContain('Removed line');
            expect(shown).toContain('Added line');
            expect(shown).not.toMatch(/\d/);
            expect(shown).not.toContain('No final newline');

            // A whole file keeps its numbers.
            await act(async () => root.render(<ApprovalReview entries={whole} maxHeight={176} />));
            await act(async () => undefined);
            expect(page.host.textContent).toContain('Removed, old line 2');
        } finally {
            i18next.removeResourceBundle('en', 'editor');
        }
    });
});
