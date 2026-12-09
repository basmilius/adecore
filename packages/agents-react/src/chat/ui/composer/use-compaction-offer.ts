import type { ProviderCapabilities } from '@adecore/agent-contracts';
import { useEffect, useState } from 'react';
import type { ChatThreadInfo, ChatThreadItem } from '../../../chat-sink';
import { useChatRow } from '../../../state/chats';
import {
    RESUME_COMPACTION_TOKENS,
    resumeCompactionDueAt,
    resumeCompactionOffer,
    watchDueAt,
    type DueClock,
    type ResumeCompactionOffer
} from '../../logic/resume-compaction';
import { useResumeCompactionDismissal } from '../../resume-compaction-dismissals';

const PAGE_CLOCK: DueClock = {
    now: () => Date.now(),
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    onWake: (wake) => {
        if (typeof window === 'undefined') {
            return () => {};
        }

        window.addEventListener('focus', wake);
        document.addEventListener('visibilitychange', wake);

        return () => {
            window.removeEventListener('focus', wake);
            document.removeEventListener('visibilitychange', wake);
        };
    }
};

/* The offer to fold a long context before a chat whose cache went cold goes on, or null when there is none. */
export function useCompactionOffer(
    chatId: string,
    info: ChatThreadInfo,
    compaction: ProviderCapabilities['compaction'] | undefined
): ResumeCompactionOffer | null {
    const dismissedTurnId = useResumeCompactionDismissal(chatId);
    const [now, setNow] = useState(Date.now);
    // The cheap half of the offer, so an active turn or a short thread neither walks items nor redraws on them.
    const couldOffer =
        compaction !== undefined &&
        compaction !== 'none' &&
        info.activeTurnId === null &&
        (info.queue ?? []).length === 0 &&
        info.usage.contextTokens >= RESUME_COMPACTION_TOKENS;

    const offerKey = useChatRow(chatId, (row) => {
        if (!couldOffer || row === undefined) {
            return null;
        }

        const items = row.order.map((id) => row.structure[id]).filter((item): item is ChatThreadItem => item !== undefined);
        const input = { info, compaction, items, dismissedTurnId };
        const dueAt = resumeCompactionDueAt(input);

        if (dueAt === null) {
            return null;
        }

        const offer = resumeCompactionOffer({ ...input, now: dueAt });

        return offer === null ? null : `${dueAt}\t${offer.turnId}`;
    });

    const separator = offerKey?.indexOf('\t') ?? -1;
    const dueAt = offerKey === null || separator === -1 ? null : Number(offerKey.slice(0, separator));
    const turnId = offerKey === null || separator === -1 ? null : offerKey.slice(separator + 1);

    // A watch for the moment the offer comes due, so a chat that can never make one keeps none.
    useEffect(() => {
        if (dueAt === null) {
            return;
        }

        return watchDueAt(dueAt, setNow, PAGE_CLOCK);
    }, [dueAt]);

    if (dueAt === null || turnId === null || now < dueAt) {
        return null;
    }

    return {
        turnId,
        tokens: info.usage.contextTokens,
        reason: info.usage.cacheExpiresAt === undefined ? 'idle' : 'cache-expired'
    };
}
