import { describe, expect, test } from 'bun:test';
import { CircleAlert } from 'lucide-react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Banner } from './Banner.tsx';

function rootClasses(markup: string): string[] {
    return markup.match(/^<div[^>]* class="([^"]*)"/)![1]!.split(' ');
}

describe('a banner', () => {
    test('lets a className replace the overlay position, with or without the placement named', () => {
        for (const placement of [undefined, 'overlay'] as const) {
            const classes = rootClasses(
                renderToStaticMarkup(<Banner placement={placement} icon={CircleAlert} tone="error" message="Failed." className="w-full" />)
            );

            expect(classes).toContain('w-full');
            expect(classes).not.toContain('absolute');
        }
    });
});
