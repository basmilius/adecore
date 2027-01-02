import type { ChatSkill, ProviderCapabilities } from '@adecore/agent-contracts';
import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatThreadInfo } from '../../../chat-sink';
import { useHostAccountRule, useHostReferables, useHostSkills } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import type { ComposerInputHandle } from '../ComposerInput';
import type { ComposerDraft } from './use-composer-draft';
import { usePromptMenus, type PromptMenus } from './use-prompt-menus';

// Commands the composer handles itself; the CLI's own ones are sent through as text.
const LOCAL_COMMANDS = ['model', 'compact', 'clear'];

const NO_SKILLS: readonly ChatSkill[] = [];

interface MenusInput {
    chatId: string;
    info: ChatThreadInfo;
    capabilities: ProviderCapabilities | undefined;
    providerName: string | undefined;
    draft: ComposerDraft;
    inputRef: RefObject<ComposerInputHandle | null>;
}

/* The pickers over a chat's composer, fed by what the chat's CLI has: its skills, its commands and its folder. */
export function useComposerMenus({ chatId, info, capabilities, providerName, draft, inputRef }: MenusInput): PromptMenus {
    const { t } = useTranslation('agent-chat');
    const scope = useChatScope();
    const referables = useHostReferables(scope.id, chatId);
    const accountRule = useHostAccountRule(scope.id, chatId);
    const hostSkills = useHostSkills(scope.id, chatId);
    const [skills, setSkills] = useState<ChatSkill[]>([]);
    const runsSkills = capabilities?.skills !== false;

    /*
     * The host's skill list, once per chat, again once the CLI announced its own after the first message,
     * and again when its process comes or goes, which is when a restart reads new skills.
     */
    useEffect(() => {
        if (!runsSkills) {
            return;
        }

        let stale = false;
        // Without a process, the host answers from its scan of the folder, narrowed to what the CLI announced,
        // so chats alike in those share a request. A running CLI may answer for itself.
        const alike = info.running ? undefined : JSON.stringify([info.provider, info.cwd, info.skills ?? null]);

        scope.chats
            .listSkills(chatId, alike)
            .then((found) => {
                if (!stale) {
                    setSkills(found);
                }
            })
            .catch(() => undefined);

        return () => {
            stale = true;
        };
    }, [scope, chatId, info.provider, info.cwd, info.skills, info.running, runsSkills]);

    return usePromptMenus({
        draft,
        inputRef,
        // A CLI that does not expand `@path` gets the text as it is, so the picker stays out of the way.
        cwd: capabilities?.mentions === false ? null : info.cwd,
        skills: runsSkills ? skills : NO_SKILLS,
        runsSkills,
        hostSkills,
        slashCommands: info.slashCommands,
        localCommands: LOCAL_COMMANDS,
        goals: capabilities?.goals !== undefined,
        providerName,
        referables,
        ownId: chatId,
        label: t('composer.inputLabel'),
        accountRule,
        home: { provider: info.provider, account: info.account }
    });
}

export type ComposerMenus = PromptMenus;
