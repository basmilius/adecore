import { ui } from '../shared/intelligent-ui-tree.ts';
import { DemoBlock } from '../shared/intelligent-ui.tsx';

const HOURS = [27, 22, 17, 15, 16, 20, 24, 28].map((price, index) => ({ label: String(10 + index), price }));

export default function LayoutsDemo() {
    return (
        <div className="flex w-full max-w-md flex-col gap-4">
            <DemoBlock
                nodes={[
                    ui(
                        'Summary',
                        { tone: 'success', badge: 'Ready', detail: 'Windows is still signing its installer' },
                        'The build stands ready on macOS and Linux'
                    ),
                    ui(
                        'Stats',
                        {},
                        ui('Stat', { label: 'Tests', value: 6812, previous: 6790 }),
                        ui('Stat', { label: 'Duration', value: 11, unit: 'min' }),
                        ui('Stat', { label: 'Crashes', value: 0, tone: 'success' })
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Stats',
                        { layout: 'rows' },
                        ui('Stat', { label: 'Commits', value: 27, previous: 41, trend: [38, 41, 22, 35, 27] }),
                        ui('Stat', { label: 'Merged', value: 6, previous: 4, tone: 'success', trend: [2, 4, 3, 5, 6] }),
                        ui('Stat', { label: 'State', value: 'quiet' })
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui('Progress', { value: 12, max: 15 }, 'Lists with filters'),
                    ui('Progress', { value: 9, max: 12, layout: 'segments', tone: 'success' }, 'Icons drawn')
                ]}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Parts',
                        { unit: 'turns' },
                        ui('Part', { value: 4120 }, 'Large model'),
                        ui('Part', { value: 1880 }, 'Small model'),
                        ui('Part', { value: 310, tone: 'neutral' }, 'Other')
                    )
                ]}
            />
            <DemoBlock
                nodes={[
                    ui('Chart', { kind: 'bar', unit: 'ct', target: 20, good: 'below', data: HOURS }),
                    ui('Chart', { kind: 'bar', unit: 'ct', target: 20, good: 'below', data: HOURS }, 'Cheapest at 13:00, for 15 ct.')
                ]}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Choices',
                        { layout: 'tiles', title: 'Which one goes first?' },
                        ui('Choice', { primary: true, context: 'Done today' }, 'The notes'),
                        ui('Choice', { context: 'Needs a review' }, 'The migration')
                    )
                ]}
                context={{ onChoose: () => undefined }}
            />
            <DemoBlock
                nodes={[
                    ui(
                        'Sources',
                        { layout: 'feature' },
                        ui('Source', { title: 'The test runner no longer hangs', url: 'https://example.com/runner', detail: 'the fix your build waited for' }),
                        ui('Source', { title: 'A new release of the bundler', url: 'https://example.org/bundler' })
                    )
                ]}
                context={{ openUrl: () => undefined }}
            />
        </div>
    );
}
