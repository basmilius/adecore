'use no memo';
/*
 * The React Compiler leaves a component that calls a hook read from a context as written, so the host's
 * hooks are called through these wrappers only. `ChatHostProvider` pins its host, so they never change.
 */
import type { ProviderPlatform } from '@adecore/agent-contracts';
import { useThemeScope } from '@adecore/ui';
import type { ReactNode } from 'react';
import type { AccountRule, CommitLink } from './host';
import {
    useChatHost,
    type ChatHost,
    type CommandLook,
    type ComposerStatusItem,
    type HostSkill,
    type HostTaskRow,
    type UiProject,
    type UnknownItemWords
} from './host';
import { referablesOfChats, type Referables } from './references';

/* The nearest `ThemeScope` wins over the host, so code in a subtree drawn in the other side draws in that side too. */
export function useHostCodeMode(): 'light' | 'dark' {
    const hostMode = useChatHost().code.useMode();

    return useThemeScope() ?? hostMode;
}

export function useHostCodeThemes(): { light: string; dark: string } {
    return useChatHost().code.useThemes();
}

export function useHostAttachmentUrl(...args: Parameters<ChatHost['attachments']['useUrl']>): ReturnType<ChatHost['attachments']['useUrl']> {
    return useChatHost().attachments.useUrl(...args);
}

export function useHostTasks(...args: Parameters<ChatHost['tasks']['useTasks']>): ReturnType<ChatHost['tasks']['useTasks']> {
    return useChatHost().tasks.useTasks(...args);
}

export function useHostTask(...args: Parameters<ChatHost['tasks']['useTask']>): ReturnType<ChatHost['tasks']['useTask']> {
    return useChatHost().tasks.useTask(...args);
}

export function useHostExtraPrompts(...args: Parameters<ChatHost['prompts']['useExtra']>): ReturnType<ChatHost['prompts']['useExtra']> {
    return useChatHost().prompts.useExtra(...args);
}

function useNoUnknownItemWords(): UnknownItemWords | null {
    return null;
}

export function useHostUnknownItemWords(): UnknownItemWords | null {
    const useWords = useChatHost().useUnknownItemWords ?? useNoUnknownItemWords;

    return useWords();
}

function useNoCommitLink(): CommitLink | null {
    return null;
}

export function useHostCommitLink(hash: string, cwd: string, scopeId: string): CommitLink | null {
    const useCommitLink = useChatHost().useCommitLink ?? useNoCommitLink;

    return useCommitLink(hash, cwd, scopeId);
}

export function useHostStreaming(): ReturnType<ChatHost['useStreaming']> {
    return useChatHost().useStreaming();
}

export function useHostSendDelivery(): ReturnType<ChatHost['useSendDelivery']> {
    return useChatHost().useSendDelivery();
}

export function useHostHidesToolCalls(...args: Parameters<ChatHost['useHidesToolCalls']>): ReturnType<ChatHost['useHidesToolCalls']> {
    return useChatHost().useHidesToolCalls(...args);
}

export function useHostTimelineFind(...args: Parameters<ChatHost['useTimelineFind']>): ReturnType<ChatHost['useTimelineFind']> {
    return useChatHost().useTimelineFind(...args);
}

function useReferablesFromChats(_scopeId: string, _chatId: string): Referables {
    return referablesOfChats(useChatHost().useReferableChats());
}

/* A host without views of its own offers its chats. */
export function useHostReferables(scopeId: string, chatId: string): Referables {
    const useReferables = useChatHost().useReferables ?? useReferablesFromChats;

    return useReferables(scopeId, chatId);
}

export function useHostLoginBlocked(...args: Parameters<ChatHost['useLoginBlocked']>): ReturnType<ChatHost['useLoginBlocked']> {
    return useChatHost().useLoginBlocked(...args);
}

function noProject(): null {
    return null;
}

function noProjects(): typeof noProject {
    return noProject;
}

export function useHostProjects(scopeId: string): (id: string) => UiProject | null {
    const useProjects = useChatHost().intelligentUi?.useProjects ?? noProjects;

    return useProjects(scopeId);
}

const NO_EXPANDING: ReturnType<NonNullable<ChatHost['useExpandingCommands']>> = [];

function noExpanding(): ReturnType<NonNullable<ChatHost['useExpandingCommands']>> {
    return NO_EXPANDING;
}

export function useHostExpandingCommands(): ReturnType<NonNullable<ChatHost['useExpandingCommands']>> {
    const useExpanding = useChatHost().useExpandingCommands ?? noExpanding;

    return useExpanding();
}

const NO_SKILLS: readonly HostSkill[] = [];

function noSkills(): readonly HostSkill[] {
    return NO_SKILLS;
}

export function useHostSkills(scopeId: string, chatId: string): readonly HostSkill[] {
    const useSkills = useChatHost().useSkills ?? noSkills;

    return useSkills(scopeId, chatId);
}

function noTaskRow(): ReactNode {
    return null;
}

export function useHostTaskRow(row: HostTaskRow): ReactNode {
    const useTaskRow = useChatHost().useTaskRow ?? noTaskRow;

    return useTaskRow(row);
}

function noPlatform(): ProviderPlatform | null {
    return null;
}

export function useHostMachinePlatform(scopeId: string): ProviderPlatform | null {
    const useMachinePlatform = useChatHost().useMachinePlatform ?? noPlatform;

    return useMachinePlatform(scopeId);
}

export function useHostProjectLook(...args: Parameters<ChatHost['useProjectLook']>): ReturnType<ChatHost['useProjectLook']> {
    return useChatHost().useProjectLook(...args);
}

export function useHostMachineLabel(...args: Parameters<ChatHost['useMachineLabel']>): ReturnType<ChatHost['useMachineLabel']> {
    return useChatHost().useMachineLabel(...args);
}

export function useHostChatPlace(...args: Parameters<ChatHost['useChatPlace']>): ReturnType<ChatHost['useChatPlace']> {
    return useChatHost().useChatPlace(...args);
}

export function useHostContextSources(...args: Parameters<ChatHost['useContextSources']>): ReturnType<ChatHost['useContextSources']> {
    return useChatHost().useContextSources(...args);
}

export function useHostWelcome(...args: Parameters<ChatHost['useWelcome']>): ReturnType<ChatHost['useWelcome']> {
    return useChatHost().useWelcome(...args);
}

export function useHostResumeAtReset(...args: Parameters<ChatHost['useResumeAtReset']>): ReturnType<ChatHost['useResumeAtReset']> {
    return useChatHost().useResumeAtReset(...args);
}

export function useHostComposerPlaceholder(...args: Parameters<ChatHost['useComposerPlaceholder']>): ReturnType<ChatHost['useComposerPlaceholder']> {
    return useChatHost().useComposerPlaceholder(...args);
}

const NO_STATUS: readonly ComposerStatusItem[] = [];

function noStatus(): readonly ComposerStatusItem[] {
    return NO_STATUS;
}

export function useHostComposerStatus(scopeId: string, chatId: string): readonly ComposerStatusItem[] {
    const useStatus = useChatHost().useComposerStatus ?? noStatus;

    return useStatus(scopeId, chatId);
}

export function useHostThreadCards(...args: Parameters<ChatHost['useThreadCards']>): ReturnType<ChatHost['useThreadCards']> {
    return useChatHost().useThreadCards(...args);
}

export function useHostReplyAuthor(...args: Parameters<ChatHost['useReplyAuthor']>): ReturnType<ChatHost['useReplyAuthor']> {
    return useChatHost().useReplyAuthor(...args);
}

export function useCommandNames(
    look: Required<Pick<CommandLook, 'useNames'>>,
    scopeId: string,
    chatId: string
): ReturnType<NonNullable<CommandLook['useNames']>> {
    return look.useNames(scopeId, chatId);
}

export function useHostCanReorderAccounts(scopeId: string): boolean {
    const useCanReorder = useChatHost().useCanReorderAccounts ?? (() => true);

    return useCanReorder(scopeId);
}

export function useHostCanShareAccountConfig(scopeId: string): boolean {
    const useCanShare = useChatHost().useCanShareAccountConfig ?? (() => false);

    return useCanShare(scopeId);
}

export function useHostCanEditQueued(scopeId: string, chatId: string): boolean {
    const useCanEdit = useChatHost().useCanEditQueued ?? (() => false);

    return useCanEdit(scopeId, chatId);
}

export function useHostCanOrderQueue(scopeId: string, chatId: string): boolean {
    const useCanOrder = useChatHost().useCanOrderQueue ?? (() => false);

    return useCanOrder(scopeId, chatId);
}

export function useHostAccountRule(scopeId: string, chatId: string): AccountRule | null {
    const useRule = useChatHost().useAccountRule ?? (() => null);

    return useRule(scopeId, chatId);
}
