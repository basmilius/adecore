# Development scripts

`@adecore/dev` holds the scripts that repositories on ADE CORE would otherwise copy from each other. You run them while you develop and in CI, and nothing of them ships in an app. The package has no dependencies and runs in Node and Bun.

::: warning
The first version of this package is not on npm yet.
:::

```sh
bun add --dev @adecore/dev
```

## How to use it

The package has no command of its own. Each entry point is a function, and your repository keeps a script of a few lines that calls it with what differs there.

| Entry point | What it does |
| --- | --- |
| [`@adecore/dev/electron`](/dev/electron) | Starts Electron once the dev server answers, under your name and icon on macOS |
| [`@adecore/dev/link`](/dev/link) | Switches between npm and a checkout of ADE CORE, and moves to another release |
| [`@adecore/dev/module-cycles`](/dev/module-cycles) | Refuses import cycles between the modules of a repository |
| [`@adecore/dev/react-compiler`](/dev/react-compiler) | Names the packages an app compiles when it reads their sources |

The names it exports are in the [reference](/dev/reference).

The package is licensed under [FSL-1.1-MIT](https://github.com/basmilius/adecore/blob/main/packages/dev/LICENSE).
