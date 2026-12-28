import { createAcpBackend, type AcpAgentSpec } from '../backends/acp-backend.ts';
import type { BackendEvent, BackendLaunch, ChatBackend, TurnInput } from '../backends/backend.ts';
import { fakeAcpWith, type FakeAcpOptions } from './fake-acp.ts';
import { inProcess, type FakeCli } from './fake-cli.ts';

export type Frame = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

export const SPEC: AcpAgentSpec = {
    name: 'Fake',
    modes: { supervised: ['ask'], 'auto-accept-edits': ['edit'], 'full-access': ['yolo'] }
};

export const launch: BackendLaunch = {
    command: ['fake-acp'],
    cwd: '/tmp',
    env: {},
    selection: { model: 'fake-small', options: {} },
    modelName: 'Fake small',
    runtimeMode: 'supervised',
    resume: null,
    generation: 1,
    instructions: null,
    resumeNote: null
};

export function turn(text: string): TurnInput {
    return { promptId: `prompt-${text}`, text, preamble: null, attachments: [], mentions: [], skills: [] };
}

export function run(options: FakeAcpOptions = {}, overrides: Partial<BackendLaunch> = {}, spec: AcpAgentSpec = SPEC, agent: FakeCli = fakeAcpWith(options)) {
    const sent: Frame[] = [];
    const events: BackendEvent[] = [];
    const waiters: Array<{ match(event: BackendEvent): boolean; resolve(event: BackendEvent): void }> = [];

    const fake = inProcess((io) => {
        const program = agent(io);

        return {
            onLine: (line) => {
                sent.push(JSON.parse(line) as Frame);
                program.onLine(line);
            }
        };
    });

    const backend: ChatBackend = createAcpBackend(spec)(
        { ...launch, ...overrides, spawn: fake.spawn },
        {
            onEvent: (event) => {
                events.push(event);

                for (const waiter of waiters.splice(0)) {
                    if (waiter.match(event)) {
                        waiter.resolve(event);
                    } else {
                        waiters.push(waiter);
                    }
                }
            }
        }
    );

    const next = <T extends BackendEvent['type']>(type: T, match: (event: Extract<BackendEvent, { type: T }>) => boolean = () => true) => {
        const fits = (event: BackendEvent): boolean => event.type === type && match(event as Extract<BackendEvent, { type: T }>);

        const raised = events.find(fits);

        if (raised) {
            return Promise.resolve(raised as Extract<BackendEvent, { type: T }>);
        }

        return new Promise<Extract<BackendEvent, { type: T }>>((resolve) => {
            waiters.push({ match: fits, resolve: (event) => resolve(event as Extract<BackendEvent, { type: T }>) });
        });
    };

    return { backend, events, sent, started: fake.started, next, methods: () => sent.flatMap((frame) => (frame.method ? [frame.method] : [])) };
}
