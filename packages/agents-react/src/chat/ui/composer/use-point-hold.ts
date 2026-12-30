import { shortcut } from '@adecore/ui';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatDraft } from '../../drafts';
import { withoutRanges } from '../../mentions';
import { isAnswered } from '../../quote';
import type { ComposerInputHandle } from '../ComposerInput';
import { openPoint } from './quote-field';
import type { ComposerNotice } from './use-notice';

const SHOW_SHORTCUT = shortcut('Tab');

interface PointHoldInput {
    draft: ChatDraft;
    /* Which draft the box holds, so the same text put in again is held again. */
    generation: number;
    inputRef: RefObject<ComposerInputHandle | null>;
    setNotice: ComposerNotice['setNotice'];
}

/*
 * Holds the first Enter on a message with several points while one of them has no answer, and says
 * what the next one does. An edit makes it another message, which is held anew. `held` says the next
 * Enter sends.
 */
export function usePointHold({ draft, generation, inputRef, setNotice }: PointHoldInput): { held: boolean; hold(): boolean } {
    const { t } = useTranslation('agent-chat');
    const [heldFor, setHeldFor] = useState<{ text: string; generation: number } | null>(null);
    const quotes = draft.quotes ?? [];
    const open = quotes.filter((quote) => !isAnswered(draft.text, quote)).length;
    const held = heldFor !== null && heldFor.text === draft.text && heldFor.generation === generation;

    const hold = (): boolean => {
        if (held || quotes.length < 2 || open === 0) {
            return false;
        }

        const nothingElse = withoutRanges(draft.text, quotes).trim() === '';

        setHeldFor({ text: draft.text, generation });

        setNotice(nothingElse ? t('composer.quote.noneAnswered') : t('composer.quote.unanswered', { count: open }), 'info', {
            label: t('composer.quote.show'),
            kbd: SHOW_SHORTCUT,
            run: () => {
                inputRef.current?.edit((state) => openPoint(state));
                inputRef.current?.focus();
            }
        });

        return true;
    };

    return { held, hold };
}
