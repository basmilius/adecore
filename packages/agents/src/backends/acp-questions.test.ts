import { describe, expect, test } from 'bun:test';
import type { RuntimeMode } from '@adecore/agent-contracts';
import antigravityQuestion from '../chat/fixtures/antigravity-1.4.1-question.json';
import grokQuestion from '../chat/fixtures/grok-1.0.62-question.json';
import { run, turn } from '../testing/acp-backend.fixture.test.ts';
import { fakeAcpCapture, type AcpCapture } from '../testing/fake-acp-capture.ts';
import type { BackendEvent } from './backend.ts';

type QuestionEvent = Extract<BackendEvent, { type: 'question.requested' }>;

async function open(capture: AcpCapture, runtimeMode: RuntimeMode = 'supervised') {
    const answers: unknown[] = [];

    const fake = run(
        {},
        { selection: { model: 'default', options: {} }, modelName: 'Default', runtimeMode },
        { name: 'Agent' },
        fakeAcpCapture(capture, answers)
    );

    await fake.backend.start();
    fake.backend.sendTurn(turn('Set it up.'));

    return { ...fake, answers };
}

describe('Grok 1.0.62', () => {
    test('asks its questions on the question card, multi-select included', async () => {
        const { backend, next } = await open(grokQuestion);
        const asked: QuestionEvent = await next('question.requested');

        expect(asked.questions).toEqual([
            {
                id: '0',
                header: '',
                question: 'Which database should the service use?',
                choices: [
                    { label: 'Postgres', description: 'The one the other services run on' },
                    { label: 'SQLite', description: 'A file beside the service' }
                ],
                multiSelect: false
            },
            {
                id: '1',
                header: '',
                question: 'Which checks should run before a release?',
                choices: [
                    { label: 'Tests', description: 'The unit tests' },
                    { label: 'Lint, strict', description: 'Every warning fails' },
                    { label: 'Types', description: 'The type check' }
                ],
                multiSelect: true
            },
            { id: '2', header: '', question: 'Anything else to keep in mind?', choices: [{ label: 'No', description: 'Nothing' }], multiSelect: false }
        ]);

        await backend.dispose();
    });

    test('answers in its own shape: labels per question text, and words of the person under Other', async () => {
        const { backend, answers, next } = await open(grokQuestion);
        const asked = await next('question.requested');

        expect(backend.respondQuestion(asked.requestId, { '0': 'SQLite', '1': 'Tests, Lint, strict', '2': 'Keep the old schema around for a week.' })).toBe(
            true
        );

        await next('turn.done');

        expect(answers).toEqual([
            {
                outcome: 'accepted',
                answers: {
                    'Which database should the service use?': ['SQLite'],
                    'Which checks should run before a release?': ['Tests', 'Lint, strict'],
                    'Anything else to keep in mind?': ['Other']
                },
                annotations: { 'Anything else to keep in mind?': { notes: 'Keep the old schema around for a week.' } }
            }
        ]);

        await backend.dispose();
    });

    test('a question turned down goes back cancelled, and a stopped turn withdraws it', async () => {
        const declined = await open(grokQuestion);
        const asked = await declined.next('question.requested');
        expect(declined.backend.declineRequest?.(asked.requestId, 'Stopped')).toBe(true);
        await declined.next('turn.done');
        expect(declined.answers).toEqual([{ outcome: 'cancelled' }]);
        await declined.backend.dispose();

        const stopped = await open(grokQuestion);
        const waiting = await stopped.next('question.requested');
        stopped.backend.interrupt();
        expect(await stopped.next('request.withdrawn')).toEqual({ type: 'request.withdrawn', requestId: waiting.requestId });
        expect(stopped.answers).toEqual([{ outcome: 'cancelled' }]);
        await stopped.backend.dispose();
    });
});

describe('Antigravity 1.4.1', () => {
    test('asks a question it sends as a permission request on the question card, even in full access', async () => {
        const { backend, events, answers, next } = await open(antigravityQuestion, 'full-access');
        const asked = await next('question.requested');

        expect(asked.questions).toEqual([
            {
                id: '0',
                header: '',
                question: 'Which test runner should I set up?',
                choices: [
                    { label: 'The built-in runner', description: '' },
                    { label: 'A separate runner', description: '' }
                ],
                multiSelect: false
            }
        ]);
        expect(events.some((event) => event.type === 'approval.requested')).toBe(false);
        expect(backend.respondQuestion(asked.requestId, { '0': 'A separate runner' })).toBe(true);
        await next('turn.done');
        expect(answers).toEqual([{ outcome: { outcome: 'selected', optionId: 'opt_separate' } }]);
        await backend.dispose();
    });

    test('turns an answer in words of its own down, since the agent takes only its choices', async () => {
        const { backend, answers, next } = await open(antigravityQuestion);
        const asked = await next('question.requested');
        expect(backend.respondQuestion(asked.requestId, { '0': 'Whatever is fastest' })).toBe(true);
        expect(await next('note')).toMatchObject({ level: 'warning' });
        await next('turn.done');
        expect(answers).toEqual([{ outcome: { outcome: 'cancelled' } }]);
        await backend.dispose();
    });
});
