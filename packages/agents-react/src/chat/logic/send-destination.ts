import type { ChatThreadInfo } from '../../chat-sink';

/*
 * Where a send goes: to the agent as a turn of its own, into the turn that runs, or onto the list of
 * tasks that go out one by one.
 */
export type SendDestination = 'agent' | 'steer' | 'list';

export interface SendDestinationInput {
    info: Pick<ChatThreadInfo, 'activeTurnId' | 'queue' | 'queueAsked' | 'queueStops' | 'goal'>;
    text: string;
    /* Whether the provider lets a send join a running turn. */
    steerable: boolean;
    /* Where a running turn takes a send by default. */
    sendDelivery: 'queue' | 'steer';
    /* Whether the chat's machine tells a message for the agent from a task, where no turn runs. */
    ordersQueue: boolean;
}

/* The messages that are tasks of the list; one sent into the running turn stands in the thread instead. */
export function waitingTasks(info: Pick<ChatThreadInfo, 'queue'>): NonNullable<ChatThreadInfo['queue']> {
    return (info.queue ?? []).filter((message) => message.steering !== true);
}

/* A path has a second slash in its first word, and a command has none. */
function opensWithCommand(text: string): boolean {
    return /^\/[^\s/]+(?:\s|$)/.test(text.trimStart());
}

/* What a press on Send does now, and with `alternate` the same press with Option or Alt. */
export function sendDestination({ info, text, steerable, sendDelivery, ordersQueue }: SendDestinationInput, alternate: boolean): SendDestination {
    const steers = (sendDelivery === 'steer') !== alternate;

    if (info.activeTurnId !== null) {
        // A goal runs as turns of its own and a command opens one, so neither joins what runs.
        return steerable && steers && info.goal?.status !== 'active' && !opensWithCommand(text) ? 'steer' : 'list';
    }

    if (waitingTasks(info).length === 0) {
        return 'agent';
    }

    // The list waits for the person, so what they write is their answer and no task.
    if (info.queueAsked !== undefined || info.queueStops === true) {
        return alternate ? 'list' : 'agent';
    }

    // Stopped, failed or held by work: a message joins the back, and lets the list go on.
    return ordersQueue && steers ? 'agent' : 'list';
}
