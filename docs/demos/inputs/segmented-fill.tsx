import { Segmented } from '@adecore/ui';
import { CalendarDays, Clock, Package } from 'lucide-react';
import { useState } from 'react';

type View = 'next' | 'week' | 'results';

export default function SegmentedFillDemo() {
    const [view, setView] = useState<View>('next');

    return (
        <div className="w-80 rounded-lg border border-border bg-surface p-2">
            <Segmented<View>
                label="View"
                size="sm"
                fill
                value={view}
                onValueChange={setView}
                options={[
                    { id: 'next', label: 'Next', icon: Clock },
                    { id: 'week', label: 'Week', icon: CalendarDays },
                    { id: 'results', label: 'Results', icon: Package }
                ]}
            />
        </div>
    );
}
