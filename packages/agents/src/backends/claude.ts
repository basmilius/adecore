import type { ModelSelection, ProviderCapabilities, RuntimeMode } from '@adecore/agent-contracts';
import type { EffortLevel, PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { effortLevel } from './limits-probe.ts';

const PERMISSION_MODE: Record<RuntimeMode, PermissionMode | null> = {
    supervised: null,
    'auto-accept-edits': 'acceptEdits',
    auto: 'auto',
    'full-access': 'bypassPermissions'
};

export function claudeRuntimeMode(mode: string): RuntimeMode | undefined {
    if (mode === 'default') {
        return 'supervised';
    }

    return (Object.keys(PERMISSION_MODE) as RuntimeMode[]).find((key) => PERMISSION_MODE[key] === mode);
}

/* The model as the CLI takes it, with `[1m]` for a 1M pick. */
export function claudeModel(selection: ModelSelection): string {
    return `${selection.model}${selection.options.contextWindow === '1m' ? '[1m]' : ''}`;
}

/* The effort the CLI takes on its flag; null for any other, which is asked for in the prompt instead. */
export function claudeEffort(selection: ModelSelection): EffortLevel | null {
    return effortLevel(selection.options.effort) ?? null;
}

/*
 * Fast mode has no flag of its own; the CLI reads it from the settings blob, which is also the
 * opt-in the init frame asks for (without it the frame answers `sdk_opt_in_required`). It only
 * takes on a model that offers it, so the catalog puts the option on those models alone.
 * A 200k pick turns auto-compact on over the person's own setting, since `claudeEnv` only moves
 * where it compacts and a CLI under `-p` never stops at a window (measured on Claude Code 2.1.283).
 * The window rides in the blob's `env` as well: an `env` in the person's own settings.json wins
 * over the process environment, and this blob wins over that file. The memory folder can only stand
 * here or in the person's own settings, since the CLI ignores it in a project's checked-in file.
 */
export function claudeSettings(selection: ModelSelection, memoryFolder?: string): ClaudeSettings | null {
    const env = claudeEnv(selection);

    const settings = {
        ...(selection.options.fastMode === true ? { fastMode: true } : {}),
        ...(selection.options.contextWindow === '200k' ? { autoCompactEnabled: true } : {}),
        ...(memoryFolder === undefined ? {} : { autoMemoryDirectory: memoryFolder }),
        ...(Object.keys(env).length > 0 ? { env } : {})
    };

    return Object.keys(settings).length > 0 ? settings : null;
}

// A type, not an interface: the SDK's `Settings` has an index signature an interface does not meet.
export type ClaudeSettings = {
    readonly fastMode?: boolean;
    readonly autoCompactEnabled?: boolean;
    readonly autoMemoryDirectory?: string;
    readonly env?: Record<string, string>;
};

/* The CLI's permission mode for a runtime mode; null for supervised, which is the CLI's default. */
export function claudePermissionMode(mode: RuntimeMode): PermissionMode | null {
    return PERMISSION_MODE[mode];
}

/*
 * Leaving out `[1m]` does not cap a model the CLI runs natively on 1M on a subscription (Fable,
 * Opus 5.5, Sonnet 5), and `autoCompactWindow` in `--settings` is ignored under `-p`: only this
 * variable holds a 200k pick (measured on Claude Code 2.1.280). It holds it only with auto-compact
 * on, which `claudeSettings` sees to, and puts it in the settings blob too.
 */
export function claudeEnv(selection: ModelSelection): Record<string, string> {
    return selection.options.contextWindow === '200k' ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } : {};
}

export const CLAUDE_CAPABILITIES: ProviderCapabilities = {
    chat: true,
    terminal: true,
    hooks: true,
    streamsToolOutput: false,
    diffs: 'before-after',
    attachments: true,
    mentions: true,
    denyReason: true,
    allowAlways: true,
    asyncQuestions: false,
    steer: true,
    compaction: 'prompt',
    reportsCost: true,
    /*
     * The CLI's `modelUsage.contextWindow` is the model's maximum, not the window a 200k pick compacts at:
     * a run started without `[1m]` reports 1000000 too (measured on Claude Code 2.1.274). The catalog
     * knows what the pick asked for, so the meter reads that and nothing here reports a window.
     */
    reportsContextWindow: false,
    reportsThinking: true,
    slashCommands: true,
    goals: 'command',
    fork: true,
    // The CLI takes the schema as an argument at its start.
    structuredOutput: 'session'
};

// Claude Code takes its flags before `--resume`, which takes the id.
export const CLAUDE_RESUME_COMMAND = 'claude {flags} --resume {id}';

/* Words the model reads as instructions, prepended to the prompt for options the CLI has no flag for. */
export function promptPrefix(selection: ModelSelection): string {
    return selection.options.effort === 'ultrathink' ? 'ultrathink\n\n' : '';
}
