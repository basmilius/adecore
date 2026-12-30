export const rootManifest = `{
    "name": "example",
    "workspaces": {
        "packages": ["apps/*"],
        "catalog": {
            "@adecore/ui": "0.23.1",
            "@adecore/terminal": "0.23.1",
            "@adecore/agents": "0.23.1"
        }
    }
}
`;

export const imageManifest = `{
    "name": "example-image",
    "workspaces": {
        "packages": ["apps/server"],
        "catalog": {
            "@adecore/ui": "0.23.1",
            "@adecore/terminal": "0.23.1",
            "@adecore/agents": "0.23.1"
        }
    }
}
`;

export const clientManifest = `{
    "name": "@example/client",
    "dependencies": {
        "@adecore/ui": "catalog:",
        "@adecore/terminal": "catalog:",
        "react": "^19.3.0"
    },
    "devDependencies": {
        "@adecore/agents": "catalog:"
    }
}
`;

export const serverManifest = `{
    "name": "@example/server",
    "dependencies": {
        "@adecore/agents": "catalog:",
        "zod": "^4.6.5"
    }
}
`;
