// Public API: exports.test.ts snapshots this list, so a name added or dropped here is an API change.
export {
    type ChatActions,
    type QueuedEdit,
    type FileRef,
    type ShellCodeBlockContext,
    type ChatPlace,
    type SubagentTask,
    type TaskRowState,
    type HostTaskRow,
    type TimelineFindOptions,
    type TimelineFind,
    type ComposerDictationProps,
    type ComposerHeaderSlotProps,
    type ComposerSlotProps,
    type ReferenceIconProps,
    type OutsideReference,
    type ComposerStatusDetail,
    type ComposerStatusItem,
    type SubagentSlotProps,
    type BackgroundCommandSlotProps,
    type ThreadCard,
    type VisualHost,
    type HostMenuAction,
    type CommitLink,
    type ReplyAuthor,
    type UnknownItemWords,
    type ChatHost,
    type UiModelViewProps,
    type CommandLook,
    type CommandLookCall,
    type CommandLookSent,
    type CommandLookMatch,
    type CommandName,
    type ToolLook,
    type ToolLookCall,
    type ToolLookMatch,
    type ToolRunCard,
    type ToolRunCardProps,
    type ToolRunStep,
    ChatHostProvider,
    type AgentMark,
    type HostSkill,
    type UiProject,
    type ChatHostLayer,
    useChatHost
} from './host/host';

export { type ChatScope, ChatScopeContext, useChatScope } from './scope';

export {
    type ChatRequestMap,
    type ChatEventMap,
    type ChatTransportStatus,
    type ChatTransport,
    ChatTransportError,
    errorCode,
    isConnectionError
} from './transport';

export { portTransport, type PortTransport, type PortTransportOptions } from './port-transport';
export { configureChatStorage } from './storage';
export { type MountedEntry, MountedRegistry } from './mounted-registry';
export { PROVIDERS_SECTION, USAGE_SECTION, settingsSection } from './settings/sections';
