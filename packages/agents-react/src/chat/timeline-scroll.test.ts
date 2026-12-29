import { afterEach, expect, test } from 'bun:test';
import { noteReadBack, setTimelineAtEnd, timelineReadBack, type ScrollGeometry } from './timeline-scroll';

const CHAT = 'chat';

/* A thread of 4,000 pixels in a view of 800, this far from its end. */
function standing(distance: number, change: Partial<ScrollGeometry> = {}): ScrollGeometry {
    const height = change.height ?? 4000;

    return { height, viewport: 800, width: 900, top: height - 800 - distance, ...change };
}

afterEach(() => {
    setTimelineAtEnd(CHAT, true);
    noteReadBack(CHAT, standing(0), standing(0));
});

test('scrolling up far enough is reading back, until the end is there again', () => {
    setTimelineAtEnd(CHAT, false);
    noteReadBack(CHAT, standing(0), standing(90));
    expect(timelineReadBack(CHAT)).toBe(false);

    noteReadBack(CHAT, standing(90), standing(600));
    expect(timelineReadBack(CHAT)).toBe(true);

    noteReadBack(CHAT, standing(600), standing(100));
    expect(timelineReadBack(CHAT)).toBe(true);

    setTimelineAtEnd(CHAT, true);
    noteReadBack(CHAT, standing(100), standing(0));
    expect(timelineReadBack(CHAT)).toBe(false);
});

test('a thread that gets narrower and so longer is not reading back', () => {
    setTimelineAtEnd(CHAT, false);
    const wide = standing(90);
    const narrow = standing(330, { height: 4400, width: 480 });
    noteReadBack(CHAT, wide, narrow);
    // A row measured again after the width settled moves the thread as well.
    noteReadBack(CHAT, narrow, { ...narrow, top: narrow.top + 20, height: narrow.height + 40 });
    expect(timelineReadBack(CHAT)).toBe(false);

    // Neither is the scroll position moving up while the width still changes.
    noteReadBack(CHAT, narrow, { ...narrow, top: narrow.top - 30, width: 500 });
    expect(timelineReadBack(CHAT)).toBe(false);
});
