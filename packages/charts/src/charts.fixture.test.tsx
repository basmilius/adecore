/*
 * What the component tests of the charts share. Named as a test so the package does not ship it; it holds none.
 */

import { UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import type { ReactNode } from 'react';
import { CHARTS_NAMESPACE, CHARTS_RESOURCES } from './locales.ts';

const i18n = i18next.createInstance();

await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { [CHARTS_NAMESPACE]: CHARTS_RESOURCES.en! } }, interpolation: { escapeValue: false } });

export function wrap(node: ReactNode): ReactNode {
    return <UIProvider i18n={i18n}>{node}</UIProvider>;
}

/* The DOM of the tests lays nothing out: every box is 600px wide, and a label 7px per character, until the returned function puts both back. */
export function stubLayout(): () => void {
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const measure = SVGTextElement.prototype.getComputedTextLength;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 600 });

    SVGTextElement.prototype.getComputedTextLength = function (this: SVGTextElement) {
        return (this.textContent?.length ?? 0) * 7;
    };

    return () => {
        if (width === undefined) {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
        } else {
            Object.defineProperty(HTMLElement.prototype, 'clientWidth', width);
        }

        SVGTextElement.prototype.getComputedTextLength = measure;
    };
}
