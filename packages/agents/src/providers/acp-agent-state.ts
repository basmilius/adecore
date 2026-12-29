import { ModelOptionDescriptorSchema, type ModelOptionDescriptor, type ProviderCapabilities } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { z } from 'zod';
import type { AcpAuthMethod, AcpSessionInfo, AcpThoughtLevel } from '../backends/acp-protocol.ts';
import { Listeners } from '../listeners.ts';
import type { ModelCatalog } from './catalog.ts';

/* Where a provider keeps what its agent reported, so a host that starts again offers it before the agent runs. The value is the provider's own. */
export interface AcpCatalogStore {
    load(): unknown;
    save(value: unknown): void;
}

/* What a store holds under `models`. */
export const AdoptedSchema = z.object({
    defaultModel: z.string().min(1),
    models: z
        .array(
            z.object({
                slug: z.string().min(1),
                name: z.string(),
                contextWindow: z.number().int().positive().optional(),
                // What a session showed this model can be asked for; absent for a model no session ran yet.
                options: z.array(ModelOptionDescriptorSchema).optional()
            })
        )
        .min(1),
    // What the last session's model can be asked for, which stands in for a model without `options`.
    options: z.array(ModelOptionDescriptorSchema)
});

export type Adopted = z.infer<typeof AdoptedSchema>;

/*
 * The agent's models with what each can be asked for. A session tells that only of the model it runs, unless the agent
 * lists it per model, so a model keeps what an earlier session showed of it. An agent's model id may reach a command
 * line, so one that reads as a flag is left out.
 */
function adoptableModels(info: AcpSessionInfo, earlier: Adopted | null): Adopted['models'] {
    const current = info.models?.current;

    return (info.models?.models ?? [])
        .filter((model) => model.id !== '' && !model.id.startsWith('-'))
        .map((model) => {
            const options =
                model.id === current
                    ? effortOption(info.thoughtLevel)
                    : model.thoughtLevel === undefined
                      ? earlier?.models.find((entry) => entry.slug === model.id)?.options
                      : effortOption(model.thoughtLevel);

            return {
                slug: model.id,
                name: model.name,
                ...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
                ...(options === undefined ? {} : { options })
            };
        });
}

/*
 * An agent may name its choices in lowercase, as Copilot CLI 1.0.101 names its efforts; a person reads them with a
 * capital like every other label. Also applied to what a store kept from before, so only the labels change, never the ids.
 */
function capitalized(option: ModelOptionDescriptor): ModelOptionDescriptor {
    if (option.type !== 'select') {
        return option;
    }

    return {
        ...option,
        choices: option.choices.map((choice) => ({ ...choice, label: choice.label.charAt(0).toLocaleUpperCase('en') + choice.label.slice(1) }))
    };
}

/* The reasoning effort a session offers, as the `effort` option the composer draws for every provider. */
function effortOption(level: AcpThoughtLevel | null): ModelOptionDescriptor[] {
    if (level === null || !level.choices.some((choice) => choice.id === level.current)) {
        return [];
    }

    return [
        {
            id: 'effort',
            label: 'Reasoning',
            type: 'select',
            // In the order of the schema, since the catalog compares texts and what a store gives back was parsed.
            choices: level.choices.map((choice) => ({
                id: choice.id,
                label: choice.name,
                ...(choice.description === null ? {} : { description: choice.description })
            })),
            defaultChoice: level.current
        }
    ];
}

/* Lays the models over the catalog; answers whether that changed it. */
export function adoptInto(catalog: ModelCatalog, adopted: Adopted): boolean {
    return catalog.adopt(
        adopted.models.map((model) => (model.options === undefined ? model : { ...model, options: model.options.map(capitalized) })),
        adopted.defaultModel,
        adopted.options.map(capitalized)
    );
}

/* Makes `target` say what `next` says, in place, since a host may hold the object itself. */
function replaceCapabilities(target: Partial<ProviderCapabilities>, next: ProviderCapabilities): void {
    for (const key of Object.keys(target) as Array<keyof ProviderCapabilities>) {
        delete target[key];
    }

    Object.assign(target, next);
}

/* Parses one stored part on its own, so a part a later version wrote differently costs only that part. */
function storedPart<T>(schema: z.ZodType<T>, value: unknown): T | null {
    const parsed = schema.safeParse(value);

    return parsed.success ? parsed.data : null;
}

interface AcpAgentStateOptions {
    catalog: ModelCatalog;
    adoptModels: boolean;
    store: AcpCatalogStore | null;
    // Whether the agent answers in a schema in its print mode, one process per schema, where it takes none over ACP, for
    // the version it named. Absent for an agent without such a mode.
    prints?: (version: string | null) => boolean;
    // The capabilities the provider reports before what the agent said is laid over them.
    base: ProviderCapabilities;
    // What the host set itself, which wins over what the agent said.
    overrides: Partial<ProviderCapabilities>;
    // The line a person's shell runs for the sign-in the agent lists; null where it lists none a terminal runs.
    signIn: (methods: readonly AcpAuthMethod[]) => string | null;
    now: () => number;
}

/*
 * What an agent reported about itself, outside any one session: the models it offers and what follows from it for the
 * provider's capabilities. Kept in the host's store when it has one, and every change is told to the listeners, so a host
 * can hand its clients the new list.
 */
export class AcpAgentState {
    // Changed in place, so a host that spread the provider into a value of its own reads the same object.
    readonly capabilities: ProviderCapabilities;
    private readonly options: AcpAgentStateOptions;
    private readonly listeners = new Listeners();
    private adopted: Adopted | null = null;
    // Whether the agent reported its context window in a `usage_update`, once in any session.
    private reportsContext = false;
    // The slash commands the last session listed; null until one did.
    private commands: string[] | null = null;
    // How the last process that spoke answers in a JSON Schema; null for one that does not and until one spoke, also after
    // a restart of the host.
    private outputSchemas: 'turn' | 'session' | null = null;
    // When a session last reported the agent's models, on the host's clock; null until one did.
    private checkedAt: number | null = null;
    // The sign-in line of the last process that listed its sign-ins; null until one listed a sign-in a terminal runs.
    private signInLine: string | null = null;

    constructor(options: AcpAgentStateOptions) {
        this.options = options;
        this.capabilities = { ...options.base, ...options.overrides };
        this.restore();
        this.refresh();
    }

    onChange(listener: () => void): () => void {
        return this.listeners.add(listener);
    }

    session(info: AcpSessionInfo): void {
        if (!this.options.adoptModels || info.models === null) {
            return;
        }

        this.checkedAt = this.options.now();
        const changed = this.adopt({
            defaultModel: info.models.current,
            models: adoptableModels(info, this.adopted),
            options: effortOption(info.thoughtLevel)
        });
        // Saved when the models stayed too, so a host that starts again knows how recent they are.
        this.save();

        if (changed) {
            this.listeners.notify();
        }
    }

    /* Takes the efforts a session showed of a model it moved to, which the agent's models keep from then on. */
    modelEffort(slug: string, level: AcpThoughtLevel | null): void {
        const adopted = this.adopted;
        const options = effortOption(level);

        if (adopted === null || JSON.stringify(adopted.models.find((model) => model.slug === slug)?.options) === JSON.stringify(options)) {
            return;
        }

        const models = adopted.models.map((model) => (model.slug === slug ? { ...model, options } : model));
        this.settle(this.adopt({ ...adopted, models }));
    }

    /* Whether a session reported the agent's models less than `maxAgeMs` ago. A time ahead of the clock counts as never, so a clock set back cannot hold the models still. */
    checkedWithin(maxAgeMs: number): boolean {
        if (this.checkedAt === null) {
            return false;
        }

        const age = this.options.now() - this.checkedAt;

        return age >= 0 && age < maxAgeMs;
    }

    commandsListed(commands: readonly string[]): void {
        const names = [...new Set(commands)].sort();

        if (this.commands !== null && JSON.stringify(names) === JSON.stringify(this.commands)) {
            return;
        }

        this.commands = names;
        const changed = this.refresh();
        // The commands are saved even when the capabilities stay, so a restart knows them too.
        this.save();

        if (changed) {
            this.listeners.notify();
        }
    }

    /* What a person's shell runs to sign the agent in, where the agent listed such a sign-in. */
    signIn(): string | undefined {
        return this.signInLine ?? undefined;
    }

    authListed(methods: readonly AcpAuthMethod[]): void {
        const line = this.options.signIn(methods);

        if (line === this.signInLine) {
            return;
        }

        this.signInLine = line;
        this.settle(true);
    }

    contextReported(): void {
        if (this.reportsContext) {
            return;
        }

        this.reportsContext = true;
        this.settle(this.refresh());
    }

    /*
     * Whether the last process answers in a schema, over ACP or in its print mode. A no is never final: the agent may have
     * been updated since, and only a start tells.
     */
    get takesOutputSchemas(): boolean {
        return this.outputSchemas !== null;
    }

    outputSchemasTold(takes: boolean, version: string | null): void {
        this.outputSchemas = takes ? 'turn' : this.options.prints?.(version) === true ? 'session' : null;

        // Nothing is saved: an agent updated while the host was down may answer otherwise.
        if (this.refresh()) {
            this.listeners.notify();
        }
    }

    private restore(): void {
        let stored: unknown;

        try {
            stored = this.options.store?.load();
        } catch {
            return;
        }

        if (!isRecord(stored)) {
            return;
        }

        const adopted = storedPart(AdoptedSchema, stored.models);

        if (adopted !== null && this.options.adoptModels) {
            this.adopt(adopted);
        }

        this.reportsContext = stored.reportsContext === true;
        this.commands = storedPart(z.array(z.string()), stored.commands);
        this.checkedAt = storedPart(z.number().nonnegative(), stored.checkedAt);
        this.signInLine = storedPart(z.string().min(1), stored.signIn);
    }

    /* What the agent showed it can do, under what the host set itself. */
    private learned(): Partial<ProviderCapabilities> {
        const commands = this.commands ?? [];

        return {
            ...(this.reportsContext ? { reportsContextWindow: true } : {}),
            ...(commands.includes('compact') ? { compaction: 'prompt' as const } : {}),
            ...(commands.includes('goal') ? { goals: 'command' as const } : {}),
            ...(this.outputSchemas === null ? {} : { structuredOutput: this.outputSchemas }),
            // From the start, so a host that asks before the agent spoke does not count on servers a run may not have.
            ...(this.outputSchemas !== 'turn' && this.options.prints !== undefined ? { structuredOutputMcp: false as const } : {})
        };
    }

    /* Lays what the agent showed over the capabilities, in place; answers whether they changed. */
    private refresh(): boolean {
        const next: ProviderCapabilities = { ...this.options.base, ...this.learned(), ...this.options.overrides };

        if (JSON.stringify(next) === JSON.stringify(this.capabilities)) {
            return false;
        }

        replaceCapabilities(this.capabilities, next);

        return true;
    }

    /* Answers whether the catalog changed; a list without its default is refused there and leaves the one adopted before. */
    private adopt(adopted: Adopted): boolean {
        if (!adopted.models.some((model) => model.slug === adopted.defaultModel)) {
            return false;
        }

        this.adopted = adopted;

        return adoptInto(this.options.catalog, adopted);
    }

    private settle(changed: boolean): void {
        if (changed) {
            this.save();
            this.listeners.notify();
        }
    }

    private save(): void {
        try {
            this.options.store?.save(this.stored());
        } catch {
            // A store that cannot write costs the next start what it would have kept, never this session.
        }
    }

    private stored(): Record<string, unknown> {
        return {
            ...(this.adopted === null ? {} : { models: this.adopted }),
            ...(this.reportsContext ? { reportsContext: true } : {}),
            ...(this.commands === null ? {} : { commands: this.commands }),
            ...(this.checkedAt === null ? {} : { checkedAt: this.checkedAt }),
            ...(this.signInLine === null ? {} : { signIn: this.signInLine })
        };
    }
}
