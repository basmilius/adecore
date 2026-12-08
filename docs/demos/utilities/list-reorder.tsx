import { Icon, moveItem, useListReorder } from '@adecore/ui';
import { GripVertical } from 'lucide-react';
import { useState } from 'react';

const STEPS = ['Write the release notes', 'Tag the release', 'Publish the packages', 'Deploy the docs'];

export default function ListReorderDemo() {
    const [steps, setSteps] = useState(STEPS);
    const reorder = useListReorder({ count: steps.length, onReorder: (from, to) => setSteps(moveItem(steps, from, to)) });

    return (
        <div className="flex w-full max-w-md flex-col gap-2">
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-1">
                {steps.map((step, index) => (
                    <button
                        key={step}
                        type="button"
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                        className={`flex cursor-grab items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-text select-none hover:bg-surface-hover ${reorder.dragging === index ? 'opacity-50' : ''}`}
                        {...reorder.rowProps(index)}
                    >
                        <Icon icon={GripVertical} size={14} className="text-text-faint" />
                        {step}
                    </button>
                ))}
            </div>
            <p className="text-xs text-text-muted">Drag a step, or focus one and press Alt with an arrow.</p>
        </div>
    );
}
