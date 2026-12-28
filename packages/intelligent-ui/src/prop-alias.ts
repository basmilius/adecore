interface AliasedEntry {
    readonly schema: { readonly shape: object };
    readonly aliases?: Readonly<Record<string, string>>;
}

/* The prop a written one stands for: its alias in the catalog, unless the written one is a prop itself or the real prop is written too. */
export function aliasedProp(entry: AliasedEntry, written: string, props: Readonly<Record<string, unknown>>): string {
    const aliases = entry.aliases ?? {};
    const target = Object.hasOwn(aliases, written) ? aliases[written] : undefined;

    return target === undefined || Object.hasOwn(props, target) || Object.hasOwn(entry.schema.shape, written) ? written : target;
}
