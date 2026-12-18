/* Just the part of hast the rehype plugins touch; the package's own types are not a dependency here. */
export interface HastText {
    type: 'text';
    value: string;
}

export interface HastElement {
    type: 'element';
    tagName: string;
    properties: Record<string, unknown>;
    children: HastNode[];
}

export type HastNode = HastText | HastElement | { type: 'comment' | 'doctype' | 'raw'; value?: string };

export interface HastParent {
    children: HastNode[];
}
