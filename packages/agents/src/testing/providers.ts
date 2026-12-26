import type { AgentKind } from '@adecore/agent-contracts';
import { DEFAULT_CODEX_CLIENT } from '../backends/codex-transport.ts';
import { createClaudeProvider } from '../providers/claude-provider.ts';
import { createCodexProvider } from '../providers/codex-provider.ts';
import type { ChatProvider } from '../providers/provider.ts';
import { ProviderRegistry, unofferedProvider } from '../providers/registry.ts';

/* Claude Code and Codex as a test wants them: the plain providers, on the default client identity. */
export const claudeProvider: ChatProvider = createClaudeProvider();
export const codexProvider: ChatProvider = createCodexProvider({ client: DEFAULT_CODEX_CLIENT });

/* The provider of a kind a test names, or the stand-in for a kind nobody offers. */
export function providerFor(kind: AgentKind): ChatProvider {
    return [claudeProvider, codexProvider].find((provider) => provider.kind === kind) ?? unofferedProvider(kind);
}

/* A registry on a machine that has only the CLIs whose commands are `installed`; without `providers` it offers the usual ones. */
export function registryWith(installed: string[], providers?: ChatProvider[]): ProviderRegistry {
    return new ProviderRegistry({
        ...(providers ? { providers } : {}),
        detect: async (command) => ({ installed: installed.includes(command), version: installed.includes(command) ? '1.0.0' : null })
    });
}
