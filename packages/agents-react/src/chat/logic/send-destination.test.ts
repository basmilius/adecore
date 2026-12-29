import { describe, expect, test } from 'bun:test';
import { sendDestination, type SendDestination, type SendDestinationInput } from './send-destination';

const message = { id: 'queued', text: 'Later', createdAt: 1 };

function both(info: Partial<SendDestinationInput['info']>, patch: Partial<Omit<SendDestinationInput, 'info'>> = {}): SendDestination[] {
    const input: SendDestinationInput = {
        info: { activeTurnId: null, ...info },
        text: 'Hello',
        steerable: true,
        sendDelivery: 'queue',
        ordersQueue: true,
        ...patch
    };

    return [sendDestination(input, false), sendDestination(input, true)];
}

describe('where a send goes, and with Option or Alt', () => {
    test('to the agent where nothing runs and nothing waits', () => {
        expect(both({})).toEqual(['agent', 'agent']);
        expect(both({ queue: [{ ...message, steering: true }] })).toEqual(['agent', 'agent']);
    });

    test('onto the list or into the turn that runs, whichever way the setting stands', () => {
        expect(both({ activeTurnId: 'turn' })).toEqual(['list', 'steer']);
        expect(both({ activeTurnId: 'turn' }, { sendDelivery: 'steer' })).toEqual(['steer', 'list']);
    });

    test('onto the list where the turn takes nothing in', () => {
        expect(both({ activeTurnId: 'turn' }, { steerable: false })).toEqual(['list', 'list']);
        expect(both({ activeTurnId: 'turn' }, { text: '/review the diff' })).toEqual(['list', 'list']);
        expect(both({ activeTurnId: 'turn' }, { text: '/src/app.ts is wrong' })).toEqual(['list', 'steer']);
        expect(both({ activeTurnId: 'turn', goal: { objective: 'Ship', status: 'active' } as never })).toEqual(['list', 'list']);
    });

    test('to the agent while the list waits for the person', () => {
        expect(both({ queue: [message], queueAsked: { turnId: 'turn' } })).toEqual(['agent', 'list']);
        expect(both({ queue: [message], queueStops: true }, { sendDelivery: 'steer' })).toEqual(['agent', 'list']);
    });

    test('behind the rest where a stop holds the list, which a machine from before cannot pass', () => {
        expect(both({ queue: [message], queuePaused: true } as never)).toEqual(['list', 'agent']);
        expect(both({ queue: [message], queuePaused: true } as never, { ordersQueue: false })).toEqual(['list', 'list']);
    });
});
