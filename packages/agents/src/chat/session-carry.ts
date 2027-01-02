import type { ModelSelection, RuntimeMode } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import type { TurnInput } from '../backends/backend.ts';
import type { TranscriptMark } from './claude-transcript.ts';
import type { ProjectorCarry } from './projector.ts';

/* Moves when a field changes its meaning or a new one cannot be done without. A chat left in another version is resumed instead. */
const CARRY_VERSION = 1;

/*
 * What a session knows of the CLI it runs that its record does not say, for the host that takes the
 * chat up with that CLI still in its turn. Plain JSON.
 */
export interface SessionCarry {
    version: typeof CARRY_VERSION;
    generation: number;
    projector: ProjectorCarry;
    backgroundReport: 'owed' | 'after-turn' | null;
    replaceProcess: boolean;
    launchedSelection: ModelSelection | null;
    launchedAccount?: string;
    launchedCwd: string | null;
    launchedRuntimeMode: RuntimeMode | null;
    launchedFolders: readonly string[];
    launchedProjectConfig: boolean;
    launchedMemoryFolder?: string;
    launchedResume: string | null;
    sentTurn: { turnId: string; input: TurnInput } | null;
    streamedReply: string | null;
    transcriptMark: TranscriptMark | null;
    startedAgain: string | null;
    quietWatched: boolean;
    quietTurnId: string | null;
    sendAfterStop: boolean;
    stoppedTurnId: string | null;
    sendAfterReplacement: boolean;
    staleResults: number;
    spokenTurnId: string | null;
    namingFailed: boolean;
    pendingNativeTitle: string | null;
    resumedForNaming: boolean;
    subagentOwners: [string, number][];
    runningAgents: [string, number][];
    stopping: [string, string][];
    orphans: string[];
    predicted: string | null;
    stoppedSinceLoad: boolean;
    pendingHints: readonly string[];
    queuedBriefs: [string, string][];
    refusedResume: { sessionId: string | null; turnId: string | null } | null;
    replacing: string | null;
    stopped: [string, string][];
}

export type SessionCarryState = Omit<SessionCarry, 'version'>;

export function sessionCarry(state: SessionCarryState): SessionCarry {
    return { version: CARRY_VERSION, ...state };
}

/* Null for what another version of this module wrote; what this version wrote is read as it is. */
export function readSessionCarry(value: unknown): SessionCarry | null {
    return isRecord(value) && value.version === CARRY_VERSION ? (value as unknown as SessionCarry) : null;
}
