import { expect, test } from 'bun:test';
import type { ChatItem } from '@adecore/agent-contracts';
import { lostWorkNote } from './lost-work.ts';
import { shortLabel } from './message-wait.ts';

test('a note that cuts a prompt or a command short never cuts an emoji in half', () => {
    const prompt: ChatItem = { id: 'user', kind: 'user', createdAt: 0, turnId: 'turn', text: `${'a'.repeat(76)}😀 and more` };
    const note = lostWorkNote({ turnId: 'turn', resumed: false, commands: [], work: [] }, [prompt]);
    const label = shortLabel({ id: 'task', kind: 'shell', description: `${'a'.repeat(58)}😀 and more`, command: null, startedAt: 0 });

    expect(note).toContain(`"${'a'.repeat(76)}..."`);
    expect(label).toBe(`${'a'.repeat(58)}…`);
});
