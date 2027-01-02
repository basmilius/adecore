import type { ChatUiAnswer, ChatUiQueryState } from '@adecore/agent-contracts';
import {
    evaluateUiBlock,
    uiInputValues,
    isUiComponent,
    UI_CATALOG_VERSION,
    UiState,
    type UiBlock,
    type UiNode,
    type UiViewNode
} from '@adecore/intelligent-ui';
import { ErrorBoundary, Tooltip } from '@adecore/ui';
import {
    createContext,
    Fragment,
    memo,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ComponentProps,
    type ReactNode
} from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown, { type Components } from 'react-markdown';
import { useChatHost } from '../../../host/host';
import { useHostProjects } from '../../../host/host-hooks';
import { DiffFallbackBoundary } from '../diff/DiffFallbackBoundary';
import { linkText } from '../link-text';
import { ReplyMarkdown } from '../Markdown';
import { rehypeFadeWords } from '../rehype-fade';
import { UiReplyNavigationContext } from '../reply-context';
import { repoLink } from '../repo-link';
import { RepoChip } from '../RepoChip';
import { UiPageMemory } from './block-local';
import { uiIsBlank, uiIsInline } from './block-parts';
import { uiChildrenOf, revealUiSource, uiLiveChoiceReason, uiUrlDomain } from './node-text';
import { UI_RENDERERS } from './registry';
import type { UiRenderContext, UiRenderer } from './render-context';
import { UiSourceCitation } from './renderers/content';
import { uiReplyParts } from './reply-parts';
import { UI_BLOCK, UiBlockFrame } from './UiBlockFrame';
import { UiFallbackPart } from './UiFallbackPart';
import { useUiDiffs } from './use-ui-diffs';
import { useUiLinks } from './use-ui-links';
import { useUiQueries, useUiLiveValues } from './use-ui-queries';

const localStates = new UiPageMemory<UiState>(64);

function localState(key: string, block: UiBlock, answered?: ChatUiAnswer): UiState {
    let state = localStates.get(key);

    if (!state) {
        state = new UiState(block);

        if (answered && answered.revision === block.revision) {
            for (const [name, value] of Object.entries(answered.values ?? {})) {
                state.set(name, value);
            }
        }

        localStates.set(key, state);
    }

    return state;
}

/*
 * Parents whose text is read as written: a short tag, and the labels of controls, whose accessible
 * name and sent text are that same string.
 */
const LITERAL_PARENTS = new Set(['Tag', 'Choice', 'Item', 'Switch', 'Button', 'Leaf']);

/*
 * Parents that stack their children, where a run of text and inline nodes is one paragraph. It takes its size
 * from what it stands in: a card is a shade smaller than the text of the reply, and a loose block is that text.
 */
const PARAGRAPHS: Readonly<Record<string, string>> = {
    [UI_BLOCK]: 'wrap-break-word text-text',
    Tab: 'wrap-break-word text-text',
    Pane: 'wrap-break-word text-text',
    Section: 'wrap-break-word text-text-muted'
};

/* Constructs that would start a block or load an image stay text; without GFM a table never forms. */
const BLOCK_CONSTRUCTS = [
    'blockQuote',
    'codeFenced',
    'codeIndented',
    'definition',
    'headingAtx',
    'htmlFlow',
    'htmlText',
    'labelStartImage',
    'list',
    'setextUnderline',
    'thematicBreak'
];

interface ProseTree {
    type: string;
    children?: ProseTree[];
    value?: string;
    data?: unknown;
}

/* Prose between the tags of a block is inline: only emphasis, code and links are Markdown, and a blank line is a line break. */
function remarkInlineProse(this: { data(): object }) {
    // The field remark-parse reads its syntax extensions from, as remark-gfm adds its own.
    const data = this.data() as { micromarkExtensions?: unknown[] };
    data.micromarkExtensions = [...(data.micromarkExtensions ?? []), { disable: { null: BLOCK_CONSTRUCTS } }];

    return (tree: ProseTree) => {
        tree.children = [
            {
                type: 'paragraph',
                children: (tree.children ?? []).flatMap((paragraph, index) => [...(index > 0 ? [{ type: 'break' }] : []), ...(paragraph.children ?? [])])
            }
        ];
    };
}

function remarkCitations() {
    return (tree: ProseTree) => {
        const visit = (parent: ProseTree) => {
            if (['link', 'inlineCode', 'code'].includes(parent.type)) {
                return;
            }

            parent.children = parent.children?.flatMap((child) => {
                if (child.type !== 'text' || !child.value) {
                    visit(child);

                    return [child];
                }

                const parts: ProseTree[] = [];
                let start = 0;

                for (const match of child.value.matchAll(/\[(\d{1,3})\]/g)) {
                    parts.push({ type: 'text', value: child.value.slice(start, match.index) });

                    parts.push({
                        type: 'citation',
                        data: { hName: 'span', hProperties: { 'data-ui-citation': match[1] } },
                        children: [{ type: 'text', value: match[0] }]
                    });

                    start = match.index + match[0].length;
                }

                parts.push({ type: 'text', value: child.value.slice(start) });

                return parts;
            });
        };

        visit(tree);
    };
}

interface CitationTarget {
    id: string;
    title: string;
    /* Absent for a source that cites a host node. */
    url?: string;
    ancestors: string[];
}

const CitationContext = createContext<{ sources: ReadonlyMap<number, CitationTarget>; reveal?: (source: CitationTarget) => void }>({ sources: new Map() });

function ProseCitation({ number, children }: { number: number; children?: ReactNode }) {
    const { sources, reveal } = useContext(CitationContext);
    const source = sources.get(number);

    return source ? <UiSourceCitation number={number} title={source.title} url={source.url} onReveal={reveal ? () => reveal(source) : undefined} /> : children;
}

function sourceTargets(nodes: readonly UiViewNode[]): Map<number, CitationTarget> {
    const lists: CitationTarget[][] = [];

    const visit = (nodes: readonly UiViewNode[], ancestors: string[] = []) => {
        for (const node of nodes) {
            const path = ['Tab', 'Section'].includes(node.type) ? [...ancestors, node.id] : ancestors;

            if (node.type === 'Sources') {
                lists.push(
                    uiChildrenOf(node, 'Source').map((source) => ({ id: source.id, title: source.props.title, url: source.props.url, ancestors: path }))
                );
            }

            visit(node.children, path);
        }
    };

    visit(nodes);

    // Numbers restart in each Sources list, so multiple lists have no unambiguous prose target.
    return new Map(lists.length === 1 ? lists[0].map((source, index) => [index + 1, source]) : []);
}

const PROSE_PLUGINS = [remarkInlineProse, remarkCitations];
const PROSE_ELEMENTS = ['p', 'br', 'strong', 'em', 'code', 'a', 'span'];
const FADE_PLUGINS = [rehypeFadeWords];
const NO_PLUGINS: typeof FADE_PLUGINS = [];

const ProseUrlContext = createContext<((url: string) => void) | undefined>(undefined);

/* Through the host only, like a Source: the address is the model's, so nothing here navigates by itself. */
function ProseLink({ href, children }: { href?: string; children?: ReactNode }) {
    const openUrl = useContext(ProseUrlContext);

    if (openUrl === undefined || href === undefined || !/^https?:\/\//i.test(href)) {
        return children;
    }

    const repo = repoLink(href);

    if (repo !== null) {
        return <RepoChip link={repo} url={href} text={linkText(children)} onOpen={() => openUrl(href)} />;
    }

    return (
        <Tooltip label={uiUrlDomain(href)}>
            <button type="button" className="cursor-pointer text-accent underline underline-offset-2 select-text" onClick={() => openUrl(href)}>
                {children}
            </button>
        </Tooltip>
    );
}

const PROSE_COMPONENTS: Components = {
    p: ({ children }) => children,
    code: ({ children }) => <code className="rounded-sm bg-ui-tile px-1 py-px font-mono text-code">{children}</code>,
    a: ({ href, children }) => <ProseLink href={href}>{children}</ProseLink>,
    span: ({ node, children, className }) =>
        node?.properties['data-ui-citation'] !== undefined ? (
            <ProseCitation number={Number(node.properties['data-ui-citation'])}>{children}</ProseCitation>
        ) : (
            <span className={className}>{children}</span>
        )
};

/*
 * Text an agent wrote in a block, as inline Markdown without raw HTML. Markdown trims a paragraph,
 * so the whitespace at either end stays text: it is the space between a word and the tag beside it.
 * While the block streams every new word fades in, as in the prose of the reply around it.
 */
const UiProse = memo(function UiProse({ text, fade, openUrl }: { text: string; fade: boolean; openUrl?: (url: string) => void }) {
    const [, lead = '', body = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];

    if (body === '') {
        return text;
    }

    return (
        <ProseUrlContext value={openUrl}>
            {lead}
            <ReactMarkdown
                remarkPlugins={PROSE_PLUGINS}
                rehypePlugins={fade ? FADE_PLUGINS : NO_PLUGINS}
                allowedElements={PROSE_ELEMENTS}
                unwrapDisallowed
                components={PROSE_COMPONENTS}
            >
                {body}
            </ReactMarkdown>
            {trail}
        </ProseUrlContext>
    );
});

/* Which text nodes of a block the agent wrote out, by id; the value of an expression is data and stays as it is. */
function writtenTexts(nodes: readonly UiNode[], into = new Map<string, boolean>()): Map<string, boolean> {
    for (const node of nodes) {
        if (node.type === '$text') {
            into.set(node.id, node.expressions.text === undefined);
        }

        writtenTexts(node.children, into);
    }

    return into;
}

interface UiNodesProps {
    nodes: readonly UiViewNode[];
    parent: string;
    texts: ReadonlyMap<string, boolean>;
    context: UiRenderContext;
}

/* The children of one parent, each in its own boundary. Where the parent stacks them, a run of text and inline nodes becomes a paragraph. */
function UiNodes({ nodes, parent, texts, context }: UiNodesProps): ReactNode {
    const drawn = (node: UiViewNode) => {
        const body = (
            <DiffFallbackBoundary fallback={<UiFallbackPart fallback={node.fallback} problem={{ kind: 'failed' }} />} resetKeys={[node]}>
                <UiNodeBody node={node} parent={parent} texts={texts} context={context} />
            </DiffFallbackBoundary>
        );

        const live = context.liveNode?.(node.id);

        if (live === undefined) {
            return <Fragment key={node.id}>{body}</Fragment>;
        }

        // Every node that reads live data has this wrapper, stale or not, so a failed read never mounts a map or a chart again.
        // Text has no element of its own to dim, so its wrapper is an inline box rather than none.
        const shape = node.type === '$text' ? 'chat-ui-live-text' : 'chat-ui-live contents';

        return (
            <span key={node.id} className={live === 'stale' ? `${shape} chat-ui-stale` : shape}>
                {body}
            </span>
        );
    };

    const paragraph = PARAGRAPHS[parent];

    if (parent === 'Choices') {
        // A primary choice stands first in the order a keyboard and a screen reader meet it too, not only on screen.
        return [...nodes].sort((a, b) => Number(b.props.primary === true) - Number(a.props.primary === true)).map(drawn);
    }

    if (paragraph === undefined) {
        return nodes.map(drawn);
    }

    const output: ReactNode[] = [];
    let run: UiViewNode[] = [];

    const close = () => {
        if (run.some((node) => !uiIsBlank(node))) {
            output.push(
                <div key={`run:${run[0]!.id}`} className={paragraph}>
                    {run.map(drawn)}
                </div>
            );
        }

        run = [];
    };

    for (const node of nodes) {
        if (uiIsInline(node)) {
            run.push(node);

            continue;
        }

        close();
        output.push(drawn(node));
    }

    close();

    return output;
}

function UiNodeBody({
    node,
    parent,
    texts,
    context
}: {
    node: UiViewNode;
    parent: string;
    texts: ReadonlyMap<string, boolean>;
    context: UiRenderContext;
}): ReactNode {
    if (node.type === '$text') {
        const text = String(node.props.text ?? '');

        return LITERAL_PARENTS.has(parent) || texts.get(node.sourceId ?? node.id) !== true ? (
            text
        ) : (
            <UiProse text={text} fade={context.phase === 'streaming'} openUrl={context.openUrl} />
        );
    }

    if (!isUiComponent(node.type)) {
        return <UiFallbackPart fallback={node.fallback} problem={{ kind: 'unknown', component: node.type }} />;
    }

    if (node.error !== undefined) {
        return <UiFallbackPart fallback={node.fallback} problem={{ kind: 'failed' }} />;
    }

    const Renderer = UI_RENDERERS[node.type] as UiRenderer<Record<string, unknown>> | null;

    if (Renderer === null) {
        return null;
    }

    return (
        <Renderer node={node} context={context}>
            <UiNodes nodes={node.children} parent={node.type} texts={texts} context={context} />
        </Renderer>
    );
}

function hasNode(nodes: readonly UiViewNode[], id: string): boolean {
    return nodes.some((node) => node.id === id || hasNode(node.children, id));
}

/* What names a block and whether it still streams; the rest of its render context the block works out itself. */
type UiBlockIdentity = Pick<UiRenderContext, 'scopeId' | 'chatId' | 'itemId' | 'blockId' | 'phase'>;

function UiBlockBody({
    block,
    context,
    answered,
    frozen
}: {
    block: UiBlock;
    context: UiBlockIdentity;
    answered?: ChatUiAnswer;
    frozen?: ChatUiQueryState['blocks'][string];
}): ReactNode {
    // The block's state changes in place and only its revision says so; compiled, the evaluation of the first revision would stay.
    'use no memo';
    const host = useChatHost();
    const { t } = useTranslation('agent-chat');
    const key = JSON.stringify([context.scopeId, context.chatId, context.itemId, block.id]);
    const [state] = useState(() => localState(key, block, answered));
    state.sync(block);

    const stateRevision = useSyncExternalStore(
        (listener) => state.subscribe(listener),
        () => state.snapshot(),
        () => state.snapshot()
    );

    const [optimistic, setOptimistic] = useState<{ revision: string; choiceId: string; state: 'sending' | 'sent' | 'queued' } | null>(null);
    const [failedChoiceId, setFailedChoiceId] = useState<string | null>(null);
    const pending = useRef(false);

    useEffect(() => {
        if (answered && answered.revision === block.revision && answered.values) {
            for (const [name, value] of Object.entries(answered.values)) {
                state.set(name, value);
            }
        }
    }, [state, answered, block.revision]);

    const answer =
        answered && answered.revision === block.revision
            ? { choiceId: answered.choiceId, state: answered.queued ? ('queued' as const) : ('sent' as const) }
            : optimistic?.revision === block.revision
              ? optimistic
              : null;

    const [element, setElement] = useState<HTMLDivElement | null>(null);
    const navigation = useContext(UiReplyNavigationContext);
    const flash = navigation?.flash;

    const flashing =
        navigation?.chatId === context.chatId && flash?.itemId === context.itemId && flash.blockId === block.id && flash.revision === block.revision;

    const queries = useUiQueries(block, state, context, element, frozen);
    const links = useUiLinks(block, state, context, queries.reads, frozen);
    // The state changes in place, so its revision is what tells this evaluation it went stale.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    const evaluation = useMemo(() => evaluateUiBlock(block, state), [block, state, stateRevision]);
    const texts = useMemo(() => writtenTexts(block.nodes), [block]);
    const sources = useMemo(() => sourceTargets(evaluation.nodes), [evaluation]);

    const citations = useMemo(
        () => ({
            sources,
            reveal: element
                ? (source: CitationTarget) => {
                      void revealUiSource(element, source.id, source.ancestors);
                  }
                : undefined
        }),
        [sources, element]
    );

    const diff = useUiDiffs(block, state, context, queries.reads, evaluation.nodes);
    const { liveValue, liveNode } = useUiLiveValues(block, evaluation.nodes, queries.currentReadings);
    const project = useHostProjects(context.scopeId);
    const sendChoice = host.intelligentUi?.sendChoice;

    const rendering: UiRenderContext = {
        ...context,
        ...links,
        project,
        diff,
        answer,
        failedChoiceId,
        live: queries.live,
        liveValue,
        liveNode,
        choiceReason: uiLiveChoiceReason(t, queries.live),
        onChoose:
            !queries.ready || queries.reading
                ? undefined
                : sendChoice && block.revision && block.complete && context.phase === 'final'
                  ? (choiceId) => {
                        if (pending.current || answer || queries.reading) {
                            return;
                        }

                        const values = uiInputValues(block, state);
                        const reads = queries.readsFor(values);

                        if (reads === null) {
                            return;
                        }

                        pending.current = true;
                        setFailedChoiceId(null);
                        const revision = block.revision!;
                        setOptimistic({ revision, choiceId, state: 'sending' });

                        void sendChoice(context.scopeId, {
                            chatId: context.chatId,
                            itemId: context.itemId,
                            blockId: block.id,
                            revision,
                            choiceId,
                            reads,
                            values
                        })
                            .then((state) => setOptimistic({ revision, choiceId, state }))
                            .catch(() => {
                                setOptimistic(null);
                                setFailedChoiceId(choiceId);
                            })
                            .finally(() => {
                                pending.current = false;
                            });
                    }
                  : undefined
    };

    // The row that was picked says so itself, so the foot only speaks for a choice the block no longer has.
    const gone = answered !== undefined && !(answered.revision === block.revision && hasNode(evaluation.nodes, answered.choiceId));
    const unknown = block.catalogVersion !== UI_CATALOG_VERSION;
    const failed = !unknown && !block.nodes.length && block.diagnostics.length > 0;
    const shownAsText = unknown ? t('blocks.unreadable') : failed ? block.diagnostics[0].message : undefined;

    return (
        <div ref={setElement} className="relative" data-ui-block={block.id} data-ui-revision={block.revision} tabIndex={-1}>
            {flashing && <span key={flash.nonce} className="chat-flash pointer-events-none absolute inset-0 rounded-lg" aria-hidden />}
            <CitationContext value={citations}>
                <UiBlockFrame
                    live={queries.live}
                    nodes={evaluation.nodes}
                    phase={context.phase}
                    fixes={[...block.diagnostics, ...evaluation.diagnostics].filter((diagnostic) => diagnostic.severity !== 'warning')}
                    shownAsText={shownAsText}
                    answered={gone ? answered : null}
                    context={rendering}
                    draw={(nodes, parent) => <UiNodes nodes={nodes} parent={parent} texts={texts} context={rendering} />}
                >
                    {unknown || failed ? <ReplyMarkdown text={block.fallback} streaming={false} /> : undefined}
                </UiBlockFrame>
            </CitationContext>
        </div>
    );
}

/* Prose and cards a block gap apart, as the rows of a turn are; text that is only the newline between two fences draws nothing. */
export function UiReply({
    text,
    blocks,
    context,
    answers,
    queries,
    reply
}: {
    text: string;
    blocks: readonly UiBlock[];
    context: Omit<UiBlockIdentity, 'blockId'>;
    answers?: Readonly<Record<string, ChatUiAnswer>>;
    queries?: ChatUiQueryState;
    reply?: ComponentProps<typeof ReplyMarkdown>['reply'];
}): ReactNode {
    return (
        <div className="flex flex-col gap-(--chat-block-gap)">
            {uiReplyParts(text, blocks, context.phase === 'streaming').map((part, index) =>
                part.kind === 'text' ? (
                    part.text.trim() !== '' && <ReplyMarkdown key={`text:${index}`} text={part.text} streaming={context.phase === 'streaming'} reply={reply} />
                ) : (
                    <ErrorBoundary key={JSON.stringify([context.scopeId, context.chatId, context.itemId, part.block.id])} label="UI block">
                        <UiBlockBody
                            block={part.block}
                            frozen={queries?.blocks[part.block.id]}
                            answered={answers?.[part.block.id]}
                            context={{ scopeId: context.scopeId, chatId: context.chatId, itemId: context.itemId, phase: context.phase, blockId: part.block.id }}
                        />
                    </ErrorBoundary>
                )
            )}
        </div>
    );
}
