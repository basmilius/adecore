import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { lendLocalStorage } from '../local-storage.fixture.test';
import {
    EMPTY_DRAFT,
    flushDrafts,
    joinDrafts,
    listenDrafts,
    offerDraft,
    packDraft,
    readDraft,
    setDraft,
    unpackDraft,
    useDrafts,
    writeDraft,
    writeDraftSoon,
    type ChatDraft
} from './drafts';
import { toWire, uploadKey } from './image-refs';

const CHAT = 'chat-synced';
const typed = (text: string): ChatDraft => ({ ...EMPTY_DRAFT, text });

const named = (): ChatDraft => {
    const upload = { name: 'a.png', mime: 'image/png', data: 'aGVsbG8=' };

    return { ...typed('see [image] here'), attachments: [upload], imageRefs: [{ from: 4, to: 11, key: uploadKey(upload) }] };
};

let giveBack: () => void;
let heard: Array<[string, string]> = [];
let stop: () => void = () => undefined;

const listen = (): void => {
    stop = listenDrafts((chatId, draft) => heard.push([chatId, draft.text]));
};

beforeEach(() => {
    jest.useFakeTimers();
    giveBack = lendLocalStorage().restore;
    heard = [];
});

afterEach(() => {
    stop();
    writeDraft(CHAT, EMPTY_DRAFT);
    flushDrafts();
    giveBack();
    jest.useRealTimers();
});

describe('a host that follows the drafts', () => {
    test('hears each change as it is typed, an offered text and the draft emptied by a send', () => {
        listen();
        writeDraftSoon(CHAT, typed('a'));
        writeDraftSoon(CHAT, typed('ab'));
        offerDraft(CHAT, 'more');
        writeDraft(CHAT, EMPTY_DRAFT);

        expect(heard).toEqual([
            [CHAT, 'a'],
            [CHAT, 'ab'],
            [CHAT, 'ab\n\nmore'],
            [CHAT, '']
        ]);
    });

    test('hears nothing when a draft is written as it already was', () => {
        writeDraft(CHAT, named());
        listen();
        // A composer that mounts reads the draft from storage and writes what it read.
        writeDraftSoon(CHAT, readDraft(CHAT));
        flushDrafts();
        writeDraft(CHAT, readDraft(CHAT));

        expect(heard).toEqual([]);
    });

    test('hears a file and a pick, which change no text', () => {
        writeDraft(CHAT, typed('see'));
        listen();
        writeDraftSoon(CHAT, { ...typed('see'), attachments: named().attachments });
        writeDraftSoon(CHAT, { ...typed('see'), attachments: named().attachments, mentions: ['src/a.ts'] });

        expect(heard).toHaveLength(2);
    });

    test('hears the name of a reference, which changes no text', () => {
        writeDraft(CHAT, { ...typed('see #plan'), references: ['view-1'] });
        listen();
        writeDraftSoon(CHAT, { ...typed('see #plan'), references: ['view-1'], referenceNames: { 'view-1': 'plan' } });
        writeDraftSoon(CHAT, { ...typed('see #plan'), references: ['view-1'], referenceNames: { 'view-1': 'plan' } });

        expect(heard).toHaveLength(1);
    });

    test('does not hear the draft it set itself, and hears the change after it', () => {
        listen();
        setDraft(CHAT, typed('from the phone'));
        writeDraftSoon(CHAT, readDraft(CHAT));
        expect(heard).toEqual([]);

        writeDraftSoon(CHAT, typed('from the phone, and on'));
        expect(heard).toEqual([[CHAT, 'from the phone, and on']]);
    });

    test('hears nothing after it stopped, while another goes on hearing', () => {
        const others: string[] = [];
        const stopFirst = listenDrafts((_, draft) => others.push(draft.text));
        listen();
        writeDraft(CHAT, typed('one'));
        stopFirst();
        writeDraft(CHAT, typed('two'));

        expect(others).toEqual(['one']);
        expect(heard).toHaveLength(2);
    });

    test('reports a listener whose promise is rejected', async () => {
        const reported = spyOn(console, 'error').mockImplementation(() => undefined);
        const failure = new Error('The listener failed.');
        stop = listenDrafts(() => Promise.reject(failure));
        writeDraft(CHAT, typed('one'));
        await Promise.resolve();
        await Promise.resolve();

        expect(reported.mock.calls).toEqual([['A listener for drafts failed.', failure]]);
        reported.mockRestore();
    });

    test('is told to the others when one of them fails', () => {
        const reported = spyOn(console, 'error').mockImplementation(() => undefined);
        const stopFirst = listenDrafts(() => {
            throw new Error('The listener failed.');
        });
        listen();
        writeDraft(CHAT, typed('one'));
        stopFirst();

        expect(heard).toEqual([[CHAT, 'one']]);
        expect(reported).toHaveBeenCalledTimes(1);
        reported.mockRestore();
    });
});

describe('a draft set from outside', () => {
    test('is the draft of a chat without a composer, over what waited for storage', () => {
        writeDraftSoon(CHAT, typed('old'));
        setDraft(CHAT, typed('one\r\ntwo'));
        flushDrafts();

        expect(readDraft(CHAT).text).toBe('one\ntwo');
        expect(useDrafts.getState().ids).toContain(CHAT);

        setDraft(CHAT, EMPTY_DRAFT);
        expect(useDrafts.getState().ids).not.toContain(CHAT);
    });
});

describe('a draft that goes elsewhere as JSON', () => {
    test('comes back with its files and the places in the text that name them', () => {
        const back = unpackDraft(JSON.parse(JSON.stringify(packDraft(named()))));

        expect(back.text).toBe('see [image] here');
        expect(back.imageRefs).toEqual([{ from: 4, to: 11, key: uploadKey(back.attachments[0]!) }]);
        expect(toWire(back)).toEqual(toWire(named()));
    });

    test('can leave its files behind, and then reads the label a person knows', () => {
        const packed = packDraft(named(), { files: false });

        expect(packed.attachments).toBeUndefined();
        expect(unpackDraft(packed)).toEqual(typed('see [Image #1] here'));
    });

    test('fills in what a packed draft leaves out', () => {
        expect(unpackDraft({ text: 'only text' })).toEqual(typed('only text'));
    });
});

test('two drafts of one chat join with the first above the second, picks of both included', () => {
    const joined = joinDrafts({ ...typed('here @a.ts'), mentions: ['a.ts'] }, { ...typed('there @b.ts'), mentions: ['b.ts'] });

    expect(joined.rejected).toEqual([]);
    expect(joined.draft.text).toBe('here @a.ts\n\nthere @b.ts');
    expect(joined.draft.mentions).toEqual(['a.ts', 'b.ts']);
});
