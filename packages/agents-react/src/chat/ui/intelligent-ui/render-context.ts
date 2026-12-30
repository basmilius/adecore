import type { UiComponentName, UiProps, UiViewNode } from '@adecore/intelligent-ui';
import type { UiLinkTarget } from '@adecore/intelligent-ui/links';
import { createContext, type ReactNode } from 'react';
import type { UiProject } from '../../../host/host';

export type { UiLinkTarget, UiProject };

/* How the host lets a link be drawn: a chip it can open, or plain text it cannot. */
export interface UiLink {
    state: 'chip' | 'plain';
    /* What the host calls the target, such as the title of a node or the subject of a commit. */
    label?: string;
    /* A second line under the label where the link stands as a row, such as a cited Source. */
    detail?: string;
    /* Why a plain link is not a chip, in its tooltip. */
    reason?: string;
    /* The stable code of that reason, which a client words itself where it knows it. */
    code?: string;

    /* What the target is doing, for a node that is an agent or a chat: `running`, `needsYou` or `done`. Any other value draws nothing. */
    status?: string;
}

/* What the host answered for an open Diff: nothing yet, the change as a unified patch, or why there is none. */
export type UiDiff =
    | { state: 'reading' }
    | {
          state: 'patch';
          patch: string;
          /* The host cut the patch short. */
          truncated: boolean;
      }
    | {
          state: 'refused';
          reason?: string;
          /* The stable code of that reason, which a client words itself where it knows it. */
          code?: string;
      };

/* The Choice that answered a block. `sending` already reads as sent, so a second click does nothing. */
interface UiAnswer {
    choiceId: string;
    state: 'sending' | 'sent' | 'queued';
}

/* What the footer of a block that reads live data says about its last reading. */
export interface UiLiveStatus {
    state: 'fresh' | 'reading' | 'failed' | 'refused';
    /* What the block reads, by the names a person knows them by. */
    sources: readonly string[];
    /* The last reading that succeeded, in milliseconds since the epoch; null when nothing was read yet. */
    readAt: number | null;
    /* The source that failed or was refused. */
    source?: string;
    /* Why a reading failed or was refused, on a line under the block. */
    reason?: string;
    /* The stable code of that reason, which a client words itself where it knows it. */
    code?: string;
}

/* Whether a node that reads live data shows its last reading (`live`) or one a failed read left behind (`stale`). */
export type UiLiveNodeState = 'live' | 'stale';

/* Live history is separate from the comparison the agent supplies in Stat.previous. */
export interface UiLiveValue {
    previous?: unknown;
    changed: boolean;
    stale: boolean;
}

/*
 * What every renderer of a block knows besides its node. The callbacks are the host's: left out, a link
 * stays plain text, a source cannot be opened and a choice stays closed.
 */
export interface UiRenderContext {
    scopeId: string;
    chatId: string;
    itemId: string;
    blockId: string;
    phase: 'streaming' | 'final';
    answer: UiAnswer | null;
    /* The Choice whose last send failed, which opened the block again. */
    failedChoiceId?: string | null;
    live?: UiLiveStatus | null;
    link?(target: UiLinkTarget): UiLink;
    openLink?(target: UiLinkTarget): void;
    /* The change the host read for the open Diff `nodeId`. Undefined, like the callback itself, for a Diff that stays a chip. */
    diff?(nodeId: string): UiDiff | undefined;
    /* Null for a project the host does not know, which stays plain words. */
    project?(id: string): UiProject | null;
    openUrl?(url: string): void;
    onChoose?(nodeId: string): void;
    /* Why the choices are closed while `onChoose` is absent, such as live data still being read; without it they say they are not available. */
    choiceReason?: string | null;
    /* Table cells use the evaluated rows index and column key. */
    liveValue?(nodeId: string, prop: string, path?: readonly [row: number, key: string]): UiLiveValue | undefined;
    /* Undefined for a node that reads no live data. */
    liveNode?(nodeId: string): UiLiveNodeState | undefined;
}

export interface UiRendererProps<Props> {
    /* Valid and evaluated; its children are there as metadata, such as the columns of a table. */
    node: UiViewNode<Props>;
    /* The rendered children, in order, each inside its own error boundary. */
    children: ReactNode;
    context: UiRenderContext;
}

export type UiRenderer<Props> = (props: UiRendererProps<Props>) => ReactNode;

/* A renderer for every name in the catalog, or null where the runtime draws the node some other way. */
export type UiRenderers = { readonly [Name in UiComponentName]: UiRenderer<UiProps<Name>> | null };

/* What the head of the card already shows. */
interface UiHead {
    /* The Summary that heads the block. */
    summaryId: string | null;
    /* The one component whose name or totals stand in the head, so it leaves them out itself. */
    mainId: string | null;
    /* The card around the block has a title of its own, so a Summary without a badge reads as text under it. */
    bare: boolean;
}

/* Undefined outside a frame, where every Summary heads. */
export const UiHeadContext = createContext<UiHead | undefined>(undefined);

/* Draws nodes as the children of `parent`, which is `$block` for the nodes of the block itself. */
export type UiDraw = (nodes: readonly UiViewNode[], parent: string) => ReactNode;

export const UiDrawContext = createContext<UiDraw>(() => null);
