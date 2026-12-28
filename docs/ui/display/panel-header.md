# PanelHeader

The bar across the top of a side panel: the panel's name, its own controls, and a close button last.

```tsx
import { PanelHeader } from '@adecore/ui';
```

<Demo src="display/panel-header" />

`title` draws the name as a [`SectionLabel`](/ui/display/section-label). Leave it out when you lay out the name yourself. Put a growing spacer between the name and the controls to push them to the end.

`variant`, a `PanelHeaderVariant`, says what the header stands beside:

- `'toolbar'`, the default, is 48 pixels tall with a border along its bottom.
- `'title-bar'` is as tall as a `WorkspaceTopRow`, for a side panel beside a title bar. A short line stands at its left, and the line below it stops 16 pixels short of either edge.

`PanelHeader` renders a `<header>` and takes its props, plus `title?: ReactNode`, `variant` and `render`. `PanelHeaderProps` is an exported type.
