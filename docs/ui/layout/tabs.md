# Tabs

Several views of one thing in a narrow pane, each tab with a count: "Links 12", "Attachments 2". A compound component. To pick a mode such as list or grid, use [`Segmented`](/ui/inputs/segmented).

```tsx
import { Tabs } from '@adecore/ui';
```

<Demo src="layout/tabs" />

```tsx
<Tabs.Root value={view} onValueChange={setView}>
    <Tabs.List aria-label="Message views" className="px-4">
        <Tabs.Tab value="links">
            Links
            <Tabs.Count value={links.length} />
        </Tabs.Tab>
    </Tabs.List>
    <Tabs.Panel value="links">…</Tabs.Panel>
</Tabs.Root>
```

## Parts

| Part | What it is |
| --- | --- |
| `Tabs.Root` | Holds the picked tab: `value` and `onValueChange(value)`, or `defaultValue` (`0` when left out). A value is a string, a number or `null`, and `onValueChange` gets the type of `value`. |
| `Tabs.List` | The strip, with a border along its bottom and a menu for the tabs that do not fit. Name it with `aria-label`. `start` holds what comes before the tabs, `end` actions after them, `after` actions right beside the last tab. |
| `Tabs.Tab` | One tab, with its `value`. `disabled` keeps it out of reach. `onClose` makes it closable, `pinned` keeps it in the strip without a close button. |
| `Tabs.Count` | The number after a label, as a [`Pill`](/ui/actions/pill), formatted for the region. Hidden at zero. |
| `Tabs.Panel` | The view of one tab, shown while that tab is picked. |

## Tabs that draw themselves

`unstyled` on `Tabs.Tab` keeps the tab's behavior and drops its look: the arrow keys, the picking and the link to its panel stay. Style it on `data-active`, which the picked tab carries, and `data-disabled`. `unstyled` on `Tabs.List` drops the strip: no border, no "More" menu and no measuring, only the list with your `className`, so lay out the tabs yourself. `start`, `end`, `after`, `variant` and `overflow` do nothing there.

```tsx
<Tabs.Root value={tab} onValueChange={setTab} className="flex flex-col">
    <Tabs.List unstyled aria-label="Board" className="flex h-12 items-center gap-0.5 border-b border-border px-2.5">
        <Tabs.Tab unstyled value="team" className="rounded-md px-2.5 py-1 text-xs text-text-muted data-[active]:bg-surface-active data-[active]:text-text">
            Team
        </Tabs.Tab>
    </Tabs.List>
    <Tabs.Panel value="team">…</Tabs.Panel>
</Tabs.Root>
```

An unstyled tab also fits in a list the library draws, such as the account tab of a [`SettingsDialog`](/ui/settings/settings-dialog#an-account-at-the-foot).

## The strip

The picked tab is underlined over the strip's border. The strip has no side padding, so its border spans the pane; inset the tabs with `className` on `Tabs.List`, such as `px-4`.

## Tabs that do not fit

The strip never scrolls or wraps. Tabs that do not fit go into a "More" menu at its end, with their icons and counts. The picked tab always stays in the strip, replacing the last visible tab if needed. Drag the demo's corner to resize it.

<Demo src="layout/tabs-overflow" />

The strip reads tabs from their props, so they must be direct children of `Tabs.List`, or an array of them.

## Closable tabs

`onClose` on `Tabs.Tab` draws a close button and also fires on a middle click and on Delete or Backspace. It only asks. Remove the tab from your list yourself, and pick the next one if it was picked. The close button is out of the tab order. Tabs in the "More" menu have no close button.

`overflow="scroll"` on `Tabs.List` scrolls an overflowing row sideways instead of using "More". Hidden edges fade and the picked tab scrolls into view. The row carries the class `tabs-scroll`.

`variant="pill"` on `Tabs.List` draws each tab as a key in a bar, filled when picked. Use it for tabs in a toolbar, where an underline would read as the pane's tabs. `TabsVariant` is its type.

`end` on `Tabs.List` holds actions at the end of the strip and `start` before the tabs; both keep their width and the tabs fit in the rest. `after` sits right beside the last tab, for a plus that adds one.

<Demo src="layout/tabs-closable" />

## Pinned tabs

`pinned` on `Tabs.Tab` hides the close button and ignores `onClose`. Like the picked tab, a pinned tab never moves into "More". The element carries `data-pinned`. Put pinned tabs at the start of your list.

<Demo src="layout/tabs-pinned" />

## Dragging tabs

`useTabDrag(options)` lets a person reorder a strip of tabs by dragging them, and drag one out into a window of its own. Spread `tabProps(key)` on each `Tabs.Tab`, put `strip` on the element around the tabs, and draw an element with the class `ade-tab-insertion` at `insertion` pixels from the strip's left while it is not null. The strip stays put while a tab is held; the line says where the tab lands, and the release moves it once. A press on a button inside a tab, such as its close button, stays that button's.

`TabDragOptions` take `keys()` and `landingOf(key, index)`, which says where among the other tabs a drop before the `index`th of them lands, or null where it stays, so pinned tabs keep their own run. `onReorder(key, landing)` moves it. Leave out the rest for a strip that only reorders:

- `onTearOut(key, center, width)`: the tab leaves the strip while held, pulled 24 pixels above or below it or out of the window. For a shell that follows a held tab into a new window.
- `onTearOff(key, at)`: a release outside the window, for a shell that cannot follow while it is held; `at` is where the new window would stand on screen.
- `dragsWindow(key)` and `onWindowDrag(key, grab)`: dragging this tab moves its window instead, as for the only tab in a window.
- `onRelease(key, window)`: the pointer let go after a tear-out or a window drag.

`tabDropIndex(strip, key, x)` counts the other tabs whose middle is left of `x`, for a drop that comes from another window. `TabDrag` is the return type.

```tsx
import { Tabs, useTabDrag } from '@adecore/ui';

function ProjectTabs({ projects, active, onSelect, onMove, onOpenWindow }: ProjectTabsProps) {
    const { strip, insertion, tabProps } = useTabDrag({
        keys: () => projects.map((project) => project.key),
        landingOf: (key, index) => index,
        onReorder: onMove,
        onTearOff: (key, at) => onOpenWindow(key, at)
    });

    return (
        <Tabs.Root ref={strip} value={active} onValueChange={(value) => onSelect(String(value))} className="relative flex min-w-0 grow">
            <Tabs.List variant="pill" overflow="scroll">
                {projects.map((project) => (
                    <Tabs.Tab key={project.key} value={project.key} {...tabProps(project.key)}>
                        {project.name}
                    </Tabs.Tab>
                ))}
            </Tabs.List>
            {insertion !== null && <span aria-hidden className="ade-tab-insertion" style={{ left: insertion }} />}
        </Tabs.Root>
    );
}
```

## Panels

`Tabs.Panel` holds one tab's view and links it to the tab for screen readers. Only the picked panel is mounted, unless it has `keepMounted`. A screen that draws its own view below the strip can leave the panels out.

## Icons

A tab takes an [`Icon`](/ui/display/icon) before its label, at 14 pixels.

<Demo src="layout/tabs-icons" />

## Keyboard

The arrow keys move between tabs and wrap. Home and End go to the first and last. Enter or Space picks the focused tab, or focus alone with `activateOnFocus` on `Tabs.List`. Disabled tabs are skipped.

## Types

`TabsRootProps`, `TabsListProps`, `TabsTabProps`, `TabsCountProps` and `TabsValue` are exported types. `TabsRootProps<Value>` takes the type of the values.
