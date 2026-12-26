/*
 * What the static tests of a UI block share: the markup of a finished block. Named as a test so the
 * package does not ship it; it holds none.
 */
import { compileUi } from '@adecore/intelligent-ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { UiReply } from './UiReply';

export const context = { scopeId: 'scope', chatId: 'chat', itemId: 'item', phase: 'final' as const };

export function drawn(source: string, extra: { phase?: 'streaming' | 'final' } = {}, host: Partial<ChatHost> = {}): string {
    const text = '```ui\n' + source + '\n```';
    const blocks = compileUi(text, { id: 'item', final: true });

    return renderToStaticMarkup(createElement(ChatHostProvider, { host }, createElement(UiReply, { text, blocks, context: { ...context, ...extra } })));
}
