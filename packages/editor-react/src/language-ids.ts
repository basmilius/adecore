const SHIKI_IDS: Record<string, string> = { typescriptreact: 'tsx', javascriptreact: 'jsx' };

/* The highlighter id of an LSP language id, for code a server sends back to be drawn. */
export function shikiLanguageOf(lspLanguageId: string): string {
    return SHIKI_IDS[lspLanguageId] ?? lspLanguageId;
}

const PATH_IDS: Record<string, string> = {
    ts: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    jsx: 'jsx',
    vue: 'vue',
    php: 'php',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'html',
    md: 'markdown',
    twig: 'twig',
    sql: 'sql',
    rs: 'rust',
    toml: 'toml',
    lua: 'lua',
    go: 'go',
    swift: 'swift',
    zig: 'zig',
    wgsl: 'wgsl',
    wesl: 'wgsl',
    glsl: 'glsl',
    vert: 'glsl',
    frag: 'glsl',
    comp: 'glsl',
    geom: 'glsl',
    tesc: 'glsl',
    tese: 'glsl',
    vsh: 'glsl',
    fsh: 'glsl',
    hlsl: 'hlsl',
    fx: 'hlsl',
    // Shiki has no Metal grammar; Metal is a dialect of C++.
    metal: 'cpp'
};

/* The highlighter id for the code of a file we only know by its path, such as a place another file refers to. */
export function shikiLanguageOfPath(path: string): string {
    return PATH_IDS[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'text';
}
