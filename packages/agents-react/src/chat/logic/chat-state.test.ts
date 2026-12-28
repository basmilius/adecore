import { describe, expect, test } from 'bun:test';
import { chatStateOf } from './chat-state';

const idle = { status: 'idle', activeTurnId: null };
const failure = { at: 1, kind: 'error' as const };
const task = { id: 'b1', kind: 'shell', description: 'Dev server', command: null, startedAt: 1 };

describe('chatStateOf', () => {
    test('a chat that asks a person needs them, whatever its last turn did', () => {
        expect(chatStateOf({ ...idle, status: 'needs-you', failure })).toBe('needs-you');
    });

    test('a chat with an open turn works', () => {
        expect(chatStateOf({ status: 'running', activeTurnId: 'turn-1' })).toBe('working');
    });

    test('a chat whose last turn ended on an error failed, also while its CLI is alive', () => {
        expect(chatStateOf({ ...idle, failure })).toBe('failed');
        expect(chatStateOf({ ...idle, failure, background: [task] })).toBe('failed');
        expect(chatStateOf({ ...idle, status: 'error' })).toBe('failed');
    });

    test('a usage limit pauses a chat, and so does an overload that is tried again', () => {
        expect(chatStateOf({ ...idle, failure: { at: 1, kind: 'usage' }, limit: { kind: 'usage' } })).toBe('paused');
        expect(chatStateOf({ ...idle, failure: { at: 1, kind: 'overload' }, limit: { kind: 'overload' }, resumeAt: 9 })).toBe('paused');
        expect(chatStateOf({ ...idle, failure: { at: 1, kind: 'overload' }, limit: { kind: 'overload' } })).toBe('failed');
    });

    test('work beside the turns counts as working, and nothing at all as finished', () => {
        expect(chatStateOf({ ...idle, delegating: true })).toBe('working');
        expect(chatStateOf({ ...idle, background: [task] })).toBe('working');
        expect(chatStateOf(idle)).toBe('finished');
        expect(chatStateOf({ ...idle, queue: [{}] })).toBe('finished');
    });
});
