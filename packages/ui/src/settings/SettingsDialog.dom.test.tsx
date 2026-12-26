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
