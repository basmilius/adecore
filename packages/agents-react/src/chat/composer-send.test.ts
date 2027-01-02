import { describe, expect, test } from 'bun:test';
import { ChatTransportError } from '../transport';
import { failedSendOutcome, registerComposerSender, sendFromComposer, sendOutcome, type ComposerSend } from './composer-send';

describe('sending from outside a composer', () => {
    test('reaches the composer of that chat and says when there is none', () => {
        const sent: ComposerSend[] = [];
        const unregister = registerComposerSender('local:chat-1', (how) => sent.push(how));
        expect(sendFromComposer('local:chat-1', 'and-new')).toBe(true);
        expect(sendFromComposer('local:chat-2')).toBe(false);
        unregister();
        expect(sendFromComposer('local:chat-1')).toBe(false);
        expect(sent).toEqual(['and-new']);
    });

    test('the first composer of a chat takes over when the second one goes', () => {
        const sent: string[] = [];
        const first = registerComposerSender('local:chat-3', () => sent.push('first'));
        const second = registerComposerSender('local:chat-3', () => sent.push('second'));
        sendFromComposer('local:chat-3');
        second();
        expect(sendFromComposer('local:chat-3')).toBe(true);
        first();
        expect(sendFromComposer('local:chat-3')).toBe(false);
        expect(sent).toEqual(['second', 'first']);
    });

    test('a composer that left does not take away the one that replaced it', () => {
        const first = registerComposerSender('local:chat-1', () => undefined);
        const sent: ComposerSend[] = [];
        registerComposerSender('local:chat-1', (how) => sent.push(how));
        first();
        expect(sendFromComposer('local:chat-1')).toBe(true);
        expect(sent).toEqual(['default']);
    });
});

describe('what became of a send', () => {
    test('the older answers read as the outcome they always meant', () => {
        expect(sendOutcome(undefined)).toBe('sent');
        expect(sendOutcome(true)).toBe('sent');
        expect(sendOutcome(false)).toBe('refused');
        expect(sendOutcome('sent')).toBe('sent');
        expect(sendOutcome('refused')).toBe('refused');
        expect(sendOutcome('uncertain')).toBe('uncertain');
    });

    test('a request that never left or that the host refused did not arrive', () => {
        expect(failedSendOutcome(new ChatTransportError('not-connected', 'down'))).toBe('refused');
        expect(failedSendOutcome(new ChatTransportError('invalid-request', 'no'))).toBe('refused');
        expect(failedSendOutcome({ code: 'forbidden' })).toBe('refused');
    });

    test('a request that went out without an answer anyone read, or a failure without a code, leaves it open', () => {
        expect(failedSendOutcome(new ChatTransportError('disconnected', 'closed'))).toBe('uncertain');
        expect(failedSendOutcome({ code: 'timeout' })).toBe('uncertain');
        expect(failedSendOutcome(new ChatTransportError('bad-reply', 'unreadable'))).toBe('uncertain');
        expect(failedSendOutcome(new Error('timeout'))).toBe('uncertain');
        expect(failedSendOutcome('boom')).toBe('uncertain');
        expect(failedSendOutcome(undefined)).toBe('uncertain');
    });
});
