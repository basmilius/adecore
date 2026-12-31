import { afterEach, expect, test } from 'bun:test';
import i18next from 'i18next';
import { Settings } from 'lucide-react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { UIProvider } from '../UIProvider.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';

const i18n = i18next.createInstance();

await i18n.init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });

const container = document.createElement('div');
let root: Root;

afterEach(async () => {
    await act(async () => {
        root.unmount();
    });

    container.remove();
});

test('leaves Enter and Escape in the search to an input method while it composes', async () => {
    const visited: string[] = [];

    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
        root.render(
            <UIProvider i18n={i18n}>
                <SettingsDialog
                    open
                    onOpenChange={() => {}}
                    section="general"
                    onNavigate={({ section }) => visited.push(section)}
                    groups={[{ label: null, sections: [{ id: 'general', icon: Settings, label: 'General', description: 'All of it', pane: () => null }] }]}
                    search={{ find: () => [{ section: 'general', id: null, label: 'General' }] }}
                />
            </UIProvider>
        );
    });

    const input = document.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;

    const press = async (key: string, isComposing: boolean): Promise<void> => {
        await act(async () => {
            input.dispatchEvent(Object.assign(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }), { isComposing }));
        });
    };

    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'ge');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await press('Enter', true);
    await press('Escape', true);
    expect(visited).toEqual([]);
    expect(input.value).toBe('ge');

    await press('Enter', false);
    expect(visited).toEqual(['general']);
});

test('fills the bar over a hero in from where its section says, and tells the backdrop how far the pane scrolled', async () => {
    document.body.append(container);
    root = createRoot(container);

    const hero = {
        id: 'about',
        icon: Settings,
        label: 'About',
        description: 'This version',
        pane: () => <p>Rows</p>,
        hero: () => <p>Hero</p>,
        heroBar: { from: 200, over: 100, theme: 'dark' as const },
        backdrop: () => <p>Sky</p>
    };

    const plain = { id: 'general', icon: Settings, label: 'General', description: 'All of it', pane: () => null };

    const show = (section: string): Promise<void> =>
        act(async () => {
            root.render(
                <UIProvider i18n={i18n}>
                    <SettingsDialog open onOpenChange={() => {}} section={section} onNavigate={() => {}} groups={[{ label: null, sections: [hero, plain] }]} />
                </UIProvider>
            );
        });

    await show('about');

    const title = (): Element => [...document.querySelectorAll('h2')].find((heading) => heading.textContent === 'About')!;
    const sky = [...document.querySelectorAll('p')].find((line) => line.textContent === 'Sky')!;
    const scrolled = (): string => sky.closest<HTMLElement>('.isolate')!.style.getPropertyValue('--settings-scroll');

    const scrollTo = async (top: number): Promise<void> => {
        const panel = document.querySelector<HTMLElement>('[role="tabpanel"]')!;

        await act(async () => {
            panel.scrollTop = top;
            panel.dispatchEvent(new Event('scroll'));
        });
    };

    await scrollTo(220);
    expect(scrolled()).toBe('220');
    expect(title().closest('[data-theme="dark"]')).not.toBeNull();

    await scrollTo(260);
    expect(title().closest('[data-theme="dark"]')).toBeNull();

    await show('general');
    expect(document.body.textContent).not.toContain('Sky');

    await show('about');
    expect(title().closest('[data-theme="dark"]')).not.toBeNull();
});
