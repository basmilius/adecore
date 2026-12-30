/**
 * The packages with React views. Their `source` condition serves uncompiled TypeScript, so an app that reads it
 * runs the React Compiler over them, and keeps Vite from pre-bundling them, which runs no plugin.
 */
export const REACT_PACKAGES: readonly string[] = ['@adecore/ui', '@adecore/agents-react', '@adecore/charts', '@adecore/editor-react', '@adecore/terminal'];

const NAMES = REACT_PACKAGES.map((name) => name.slice('@adecore/'.length)).join('|');

/**
 * Matches the TypeScript of those packages, installed from npm or linked to a checkout, with the slashes of any
 * platform. The folder of the checkout starts with `adecore`.
 */
export const REACT_PACKAGE_SOURCES: RegExp = new RegExp(
    String.raw`[\\/](?:adecore[^\\/]*[\\/]packages|node_modules[\\/]@adecore)[\\/](?:${NAMES})[\\/]src[\\/].*\.tsx?(?:$|\?)`
);
