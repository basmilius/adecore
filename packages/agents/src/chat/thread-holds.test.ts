import { expect, test } from 'bun:test';
import { probeThread } from './chat-session.fixture.test.ts';

test('a hold reads as needs-you until its last key is released', () => {
    const chat = probeThread({ status: 'running', activeTurnId: 'turn-1' });
    expect(chat.hold('card-1')).toBe(true);
    expect(chat.hold('card-1')).toBe(false);
    expect(chat.hold('card-2')).toBe(true);
    expect(chat.statusFor('turn-1')).toBe('needs-you');
    expect(chat.release('card-1')).toBe(true);
    expect(chat.statusFor('turn-1')).toBe('needs-you');
    expect(chat.release('card-2')).toBe(true);
    expect(chat.release('card-2')).toBe(false);
    expect(chat.statusFor('turn-1')).toBe('running');
    expect(chat.statusFor(null)).toBe('idle');
});

test('a running turn keeps reading needs-you while held, and any other status passes through', () => {
    const chat = probeThread({ status: 'running', activeTurnId: 'turn-1' });
    chat.hold('card');
    expect(chat.setStatus('running')).toMatchObject({ type: 'info', info: { status: 'needs-you' } });
    expect(chat.patchInfo({ status: 'idle', activeTurnId: null })).toMatchObject({ info: { status: 'idle' } });
    expect(chat.setStatus('error')).toMatchObject({ info: { status: 'error' } });
    chat.release('card');
    expect(chat.setStatus('running')).toMatchObject({ info: { status: 'running' } });
});
