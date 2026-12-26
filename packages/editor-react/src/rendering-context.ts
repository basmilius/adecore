import { createContext, useContext, useEffect, useState } from 'react';

export interface EditorRendering {
    readonly theme: string;
    highlight?(code: string, language: string, theme: string): Promise<string>;
}

export const RenderingContext = createContext<EditorRendering>({ theme: 'light' });

export function useEditorRendering(): EditorRendering {
    return useContext(RenderingContext);
}

/* The syntax-colored markup of a piece of code; null until the highlighter has answered, when it fails, and without code. */
export function useHighlightedHtml(code: string | null, language: string): string | null {
    const { theme, highlight } = useEditorRendering();
    const [done, setDone] = useState<{ key: string; html: string } | null>(null);
    const key = `${language}\0${theme}\0${code}`;

    useEffect(() => {
        if (code === null || highlight === undefined) {
            return;
        }

        let alive = true;

        highlight(code, language, theme)
            .then((html) => alive && setDone({ key, html }))
            .catch(() => undefined);

        return () => {
            alive = false;
        };
    }, [code, language, theme, key, highlight]);

    return code !== null && done?.key === key ? done.html : null;
}
