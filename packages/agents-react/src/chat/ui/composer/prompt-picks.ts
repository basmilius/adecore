import type { ChatSendExtras } from '../../../chat-client';
import { type Referables } from '../../../host/references';
import { referenceTokens } from '../../chat-references';
import { shownChips, type ChipDraft } from '../../draft-chips';
import type { ChipRange } from '../../mentions';
import type { PromptDraft } from './use-prompt-menus';

/*
 * What a prompt still holds of what was picked in it, as a send of the composer carries it: the chips
 * the box draws, in text order and without doubles, so this reads the draft before its pills become labels.
 */
export function promptPicks(
    value: PromptDraft & Pick<ChipDraft, 'attachments' | 'imageRefs'>,
    referables: Referables
): Pick<ChatSendExtras, 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'> {
    const tokens = referenceTokens([...value.chats, ...value.references], referables.items, value.referenceNames);
    const chips = shownChips(value, tokens);
    const shown = (kind: ChipRange['kind']): string[] => [...new Set(chips.filter((chip) => chip.kind === kind).map((chip) => chip.value))];

    const chats = shown('reference').filter((id) => value.chats.includes(id));
    // A machine that resolves only chats would drop the rest.
    const references = referables.chatsOnly ? [] : shown('reference').filter((id) => value.references.includes(id));
    const spelled = tokens.filter(({ id }) => chats.includes(id) || references.includes(id)).map(({ id, name }) => [id, name] as const);

    return {
        mentions: shown('mention'),
        skills: shown('skill'),
        chats,
        references,
        ...(spelled.length === 0 ? {} : { referenceNames: Object.fromEntries(spelled) })
    };
}
