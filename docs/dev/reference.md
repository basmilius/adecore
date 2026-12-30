# Reference

Every name each entry point exports. Anything not listed is internal and may change in any release.

## `@adecore/dev/electron`

| Name | Kind | |
| --- | --- | --- |
| [`launchElectron`](/dev/electron#the-launch) | function | `(launch: ElectronLaunch) => Promise<void>` |
| [`ElectronLaunch`](/dev/electron#the-launch) | type | The executable, its environment and what to wait for |
| [`prepareMacDevelopmentApp`](/dev/electron#the-app-on-macos) | function | `(app: MacDevelopmentApp) => string` |
| [`MacDevelopmentApp`](/dev/electron#the-app-on-macos) | type | The name, the bundle id and the icon |

## `@adecore/dev/link`

| Name | Kind | |
| --- | --- | --- |
| [`runLinkCommand`](/dev/link) | function | `(options: LinkOptions, args?: readonly string[]) => Promise<void>` |
| [`LinkOptions`](/dev/link#options) | type | `root` and `catalogCopies` |

## `@adecore/dev/module-cycles`

| Name | Kind | |
| --- | --- | --- |
| [`checkModuleCycles`](/dev/module-cycles) | function | `(options: ModuleCycleOptions) => void` |
| `ModuleCycleOptions` | type | `root`: the root of the git repository, a `string` |

## `@adecore/dev/react-compiler`

| Name | Kind | |
| --- | --- | --- |
| [`REACT_PACKAGES`](/dev/react-compiler) | const | `readonly string[]` |
| [`REACT_PACKAGE_SOURCES`](/dev/react-compiler) | const | `RegExp` |
