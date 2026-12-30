import type { ChatSendExtras } from '../../../chat-client';
import { type Referables } from '../../../host/references';
import { referenceTokens } from '../../chat-references';
import { presentMentions, presentReferences, presentSkills, withoutRanges } from '../../mentions';
import type { PromptDraft } from './use-prompt-menus';

/* What a prompt still holds of what was picked in it, as a send of the composer carries it. */
export function promptPicks(
    value: PromptDraft,
    referables: Referables
): Pick<ChatSendExtras, 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'> {
    // The words of a quote are not the person's, so what they spell is no pick.
    const text = withoutRanges(value.text, value.quotes ?? []).trim();
    const tokens = referenceTokens([...value.chats, ...value.references], referables.items, value.referenceNames);

    const chats = presentReferences(text, value.chats, tokens);
    // A machine that resolves only chats would drop the rest.
    const references = referables.chatsOnly ? [] : presentReferences(text, value.references, tokens);
    const spelled = tokens.filter(({ id }) => chats.includes(id) || references.includes(id)).map(({ id, name }) => [id, name] as const);

    return {
        mentions: presentMentions(text, value.mentions),
        skills: presentSkills(text, value.skills),
        chats,
        references,
        ...(spelled.length === 0 ? {} : { referenceNames: Object.fromEntries(spelled) })
    };
}
