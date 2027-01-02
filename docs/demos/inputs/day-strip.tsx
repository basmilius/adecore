import { DayStrip, type DayMark } from '@adecore/ui';
import { useState } from 'react';

const TODAY = '2027-01-07';

const MARKS: Record<string, DayMark> = {
    '2027-01-05': { tone: 'error', label: 'a build failed' },
    '2027-01-07': { tone: 'needsYou', label: 'needs you' }
};

export default function DayStripDemo() {
    const [day, setDay] = useState(TODAY);

    return (
        <div className="w-80 rounded-lg border border-border bg-surface p-2">
            <DayStrip label="Day" value={day} onValueChange={setDay} today={TODAY} min="2026-12-07" max="2027-02-21" marks={MARKS} />
        </div>
    );
}
