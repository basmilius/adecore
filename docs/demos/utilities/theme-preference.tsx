import { createThemeStore, Segmented, type ThemePreference } from '@adecore/ui';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect } from 'react';
import { SITE_THEME } from '../shared/site-theme.ts';

// An app writes `createThemeStore({ key: 'my-app.theme' })`. This one shares the setting of the site.
const useTheme = createThemeStore(SITE_THEME);

export default function ThemePreferenceDemo() {
    const { preference, resolved, setPreference } = useTheme();

    // An app starts the store before its first render instead.
    useEffect(() => useTheme.getState().start(), []);

    return (
        <div className="flex flex-col items-center gap-3">
            <Segmented<ThemePreference>
                label="Theme"
                value={preference}
                onValueChange={setPreference}
                options={[
                    { id: 'light', label: 'Light', icon: Sun },
                    { id: 'dark', label: 'Dark', icon: Moon },
                    { id: 'system', label: 'System', icon: Monitor }
                ]}
            />
            <p className="text-sm text-text-muted">
                {preference === 'system' ? `The system asks for ${resolved}.` : `Always ${resolved}, whatever the system asks for.`}
            </p>
        </div>
    );
}
