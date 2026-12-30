import type { ChatSendExtras } from '../../../chat-client';
import { type Referables } from '../../../host/references';
import { referenceTokens } from '../../chat-references';
import { shownChips, type ChipDraft } from '../../draft-chips';
import { presentMentions, presentSkills, withoutRanges } from '../../mentions';
import type { PromptDraft } from './use-prompt-menus';

/*
 * What a prompt still holds of what was picked in it, as a send of the composer carries it. The
 * references are the ones the box draws, so they are read in the draft before its pills become labels.
 * Files and skills are looked up in `sent`, the text as it leaves, where no name matches a placeholder.
 */
export function promptPicks(
    value: PromptDraft & Pick<ChipDraft, 'attachments' | 'imageRefs'>,
    referables: Referables,
    sent: Pick<PromptDraft, 'text' | 'quotes'> = value
): Pick<ChatSendExtras, 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'> {
    // The words of a quote are not the person's, so what they spell is no pick.
    const text = withoutRanges(sent.text, sent.quotes ?? []).trim();
    const tokens = referenceTokens([...value.chats, ...value.references], referables.items, value.referenceNames);
    const shown = [...new Set(shownChips(value, tokens).flatMap((chip) => (chip.kind === 'reference' ? [chip.value] : [])))];

    const chats = shown.filter((id) => value.chats.includes(id));
    // A machine that resolves only chats would drop the rest.
    const references = referables.chatsOnly ? [] : shown.filter((id) => value.references.includes(id));
    const spelled = tokens.filter(({ id }) => chats.includes(id) || references.includes(id)).map(({ id, name }) => [id, name] as const);

    return {
        mentions: presentMentions(text, value.mentions),
        skills: presentSkills(text, value.skills),
        chats,
        references,
        ...(spelled.length === 0 ? {} : { referenceNames: Object.fromEntries(spelled) })
    };
}
