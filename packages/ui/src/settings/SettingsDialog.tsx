import { Tabs } from '@base-ui/react/tabs';
import clsx from 'clsx';
import { Search, X, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseButton } from '../CloseButton.tsx';
import { DialogDescription, DialogPopup, DialogRoot, DialogTitle } from '../dialog/parts.tsx';
import { ErrorBoundary } from '../ErrorBoundary.tsx';
import { Icon } from '../Icon.tsx';
import { IconButton } from '../IconButton.tsx';
import { Input } from '../Input.tsx';
import { LazyBoundary } from '../LazyBoundary.tsx';
import { markScrollFade } from '../scroll-fade.ts';
import { ScrollArea } from '../ScrollArea.tsx';
import { Select } from '../Select.tsx';
import type { ThemeSide } from '../theme-scope.ts';
import { SettingsTabSlotContext } from './tab-slot.ts';
import { SettingsTargetContext } from './target.ts';

/* A pane that is not split scrolls as one column: the panel's own props land on the viewport, which stays the tab panel. */
function renderScrollingPanel({ ref, className, ...props }: ComponentProps<'div'>) {
    return <ScrollArea ref={ref} className="min-h-0 min-w-0 grow" viewportClassName={className} {...props} />;
}

export interface SettingsHeroBar {
    /* How many pixels the pane scrolls before the bar starts to fill in; none by default. */
    from?: number;

    /* Over how many pixels it fills in from there; 70 by default. */
    over?: number;

    /* The side of the theme the bar's words take until it is half filled in, for a hero that keeps one side in both. */
    theme?: ThemeSide;
}

export interface SettingsSectionEntry {
    id: string;
    icon: LucideIcon;
    label: string;
    description: string;

    /* Rendered in a `LazyBoundary`, so a lazy component loads when its section is opened. */
    pane: ComponentType;

    /* A list beside a detail that scrolls on its own (`MasterDetail`), instead of one padded column. */
    split?: boolean;

    /* Runs to the pane's edges, with the title bar floating over its top; a `split` section draws none. */
    hero?: ComponentType;

    /* How the title bar over the `hero` fills in. */
    heroBar?: SettingsHeroBar;

    /* Stands still behind the `hero`, the pane and the title bar. It and the hero read how far the pane has scrolled
       from `--settings-scroll`, a number of pixels without a unit. */
    backdrop?: ComponentType;
}

export interface SettingsGroupEntry {
    /* The first group usually goes without one. */
    label: string | null;

    sections: readonly SettingsSectionEntry[];
}

export interface SettingsSearchResult {
    section: string;

    /* The row to reveal (a `SettingsRow` `searchId`), or null for a result that is the pane itself. */
    id: string | null;

    label: string;
}

export interface SettingsSearch {
    find(query: string): readonly SettingsSearchResult[];

    /* The printed shortcut that focuses the field. */
    hint?: string;

    /* Focuses and selects the field each time it grows. */
    focusAt?: number;
}

export interface SettingsDialogProps {
    open: boolean;
    onOpenChange(open: boolean): void;
    section: string;
    onNavigate(next: { section: string; target?: string | null }): void;
    groups: readonly SettingsGroupEntry[];
    footer?: readonly SettingsSectionEntry[];

    /* Under the footer sections, past a hairline: a section whose tab the app draws itself (a `Tabs.Tab`
       with the section's id as its value), such as an account. */
    account?: { section: SettingsSectionEntry; tab: ReactNode };

    /* Before the title, such as the app's mark at 16 or 20 pixels. Hidden from a screen reader, which reads the title alone. */
    heading?: ReactNode;

    /* The title of the dialog, where it is the settings of one thing and not the app's; "Settings" in the person's language by default. */
    title?: string;

    search?: SettingsSearch;

    /* The row a search result jumped to, lit until `onTargetShown`. */
    target?: string | null;

    onTargetShown?(): void;

    className?: string;

    ref?: Ref<HTMLDivElement>;
}

/* How far a pane with a hero scrolls before the title bar over it is filled in. */
const BAR_FILL_DISTANCE = 70;

const NAV_ITEM =
    'flex h-8 min-w-0 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm focus-visible:-outline-offset-2 text-text-muted hover:bg-surface-hover hover:text-text data-active:bg-surface-active data-active:text-text';

function NavTab({ section }: { section: SettingsSectionEntry }) {
    return (
        <Tabs.Tab value={section.id} className={NAV_ITEM}>
            <Icon icon={section.icon} size={16} className="shrink-0 text-text-faint" />
            <span className="truncate">{section.label}</span>
        </Tabs.Tab>
    );
}

function SettingsNav({ groups, footer, account }: Required<Pick<SettingsDialogProps, 'groups' | 'footer'>> & Pick<SettingsDialogProps, 'account'>) {
    const { t } = useTranslation('ui');

    return (
        <Tabs.List aria-label={t('settings.sections')} activateOnFocus className="flex min-h-0 grow flex-col">
            {/* A list cut off by the footer fades at the edge that hides a section, so the cut never reads as the end. */}
            <ScrollArea viewportRef={markScrollFade} viewportClassName="scroll-fade-y flex flex-col gap-3.5">
                {groups.map((group) => (
                    <div key={group.sections[0]!.id} className="flex flex-col gap-0.5">
                        {group.label !== null && <span className="px-2.5 pt-2.5 pb-1 text-xs font-medium text-text-faint">{group.label}</span>}
                        {group.sections.map((section) => (
                            <NavTab key={section.id} section={section} />
                        ))}
                    </div>
                ))}
            </ScrollArea>
            {(footer.length > 0 || account) && (
                <div className="mt-auto flex flex-col gap-3 pt-3.5">
                    {footer.map((section) => (
                        <NavTab key={section.id} section={section} />
                    ))}
                    {account && <div className="-mx-3 -mb-1 border-t border-border px-3 pt-3">{account.tab}</div>}
                </div>
            )}
        </Tabs.List>
    );
}

interface SearchFieldProps {
    search: SettingsSearch;
    query: string;
    onQuery(query: string): void;
    onPick(result: SettingsSearchResult): void;
}

function SearchField({ search, query, onQuery, onPick }: SearchFieldProps) {
    const { t } = useTranslation('ui');
    const input = useRef<HTMLInputElement>(null);
    const focusAt = search.focusAt ?? 0;

    useEffect(() => {
        if (focusAt > 0) {
            input.current?.focus();
            input.current?.select();
        }
    }, [focusAt]);

    return (
        <div className="relative shrink-0">
            <Icon icon={Search} size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-text-faint" />
            <Input
                ref={input}
                className="pr-12 pl-8 text-xs"
                placeholder={t('settings.search.placeholder')}
                aria-label={t('settings.search.placeholder')}
                value={query}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => onQuery(event.target.value)}
                onKeyDown={(event) => {
                    // Enter and Escape belong to the input method while it composes.
                    if (event.nativeEvent.isComposing) {
                        return;
                    }

                    // Escape clears the search first; the dialog only closes on an empty field.
                    if (event.key === 'Escape' && query) {
                        event.stopPropagation();
                        onQuery('');
                    }

                    if (event.key === 'Enter') {
                        const first = search.find(query)[0];

                        if (first) {
                            onPick(first);
                        }
                    }
                }}
            />
            {query ? (
                <IconButton
                    icon={X}
                    size="sm"
                    label={t('settings.search.clear')}
                    tooltip={false}
                    className="absolute top-1/2 right-1 -translate-y-1/2"
                    onClick={() => onQuery('')}
                />
            ) : (
                search.hint && (
                    <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-text-faint" aria-hidden>
                        {search.hint}
                    </span>
                )
            )}
        </div>
    );
}

interface SearchResultsProps {
    search: SettingsSearch;
    query: string;
    labelOf(section: string): string;
    onPick(result: SettingsSearchResult): void;
}

function SearchResults({ search, query, labelOf, onPick }: SearchResultsProps) {
    const { t, i18n } = useTranslation('ui');
    // The language is a dependency the linter cannot see; every result reads its words off i18next.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    const results = useMemo(() => search.find(query), [search.find, query, i18n.language]);

    if (results.length === 0) {
        return <p className="px-2.5 py-1 text-xs break-words text-text-muted">{t('settings.search.none', { query: query.trim() })}</p>;
    }

    return (
        <ScrollArea render={<ul />} viewportClassName="flex flex-col gap-0.5" aria-label={t('settings.search.results')}>
            {results.map((result) => (
                <li key={`${result.section}:${result.id ?? ''}`}>
                    <button
                        type="button"
                        className="flex w-full min-w-0 flex-col rounded-md px-2.5 py-1.5 text-left hover:bg-surface-hover"
                        onClick={() => onPick(result)}
                    >
                        <span className="truncate text-sm text-text">{result.label}</span>
                        <span className="truncate text-xs text-text-faint">{result.id === null ? t('settings.search.pane') : labelOf(result.section)}</span>
                    </button>
                </li>
            ))}
        </ScrollArea>
    );
}

/* A pane mounts only while its section is open. */
export function SettingsDialog({
    open,
    onOpenChange,
    section,
    onNavigate,
    groups,
    footer = [],
    account,
    heading,
    title,
    search,
    target = null,
    onTargetShown,
    className,
    ref
}: SettingsDialogProps) {
    const { t } = useTranslation('ui');
    const name = title ?? t('settings.title');
    const [query, setQuery] = useState('');
    const sections = [...groups.flatMap((group) => group.sections), ...footer, ...(account ? [account.section] : [])];
    const meta = sections.find((entry) => entry.id === section) ?? sections[0]!;
    const items = sections.map((entry) => ({ value: entry.id, label: entry.label }));
    const searching = search !== undefined && query.trim() !== '';
    const floating = meta.hero !== undefined && !meta.split;
    const Backdrop = floating ? meta.backdrop : undefined;
    const barTheme = floating ? meta.heroBar?.theme : undefined;
    const column = useRef<HTMLDivElement>(null);
    const barFill = useRef<HTMLDivElement>(null);
    const [barFilled, setBarFilled] = useState(false);
    // The next pane opens at its top, and so does this one when the dialog opens again.
    const openPane = open ? meta.id : null;
    const [filledPane, setFilledPane] = useState(openPane);

    if (filledPane !== openPane) {
        setFilledPane(openPane);
        setBarFilled(false);
    }

    const [tabSlot, setTabSlot] = useState<HTMLDivElement | null>(null);
    // The latest callback behind a stable one, so a lit row's timer does not start over on every render.
    const latestShown = useRef(onTargetShown);

    useEffect(() => {
        latestShown.current = onTargetShown;
    });

    useLayoutEffect(() => {
        column.current?.style.removeProperty('--settings-scroll');
    }, [openPane]);

    const onPaneScroll = (top: number): void => {
        const { from = 0, over = BAR_FILL_DISTANCE } = meta.heroBar ?? {};
        const fill = Math.min(Math.max((top - from) / over, 0), 1);
        barFill.current?.style.setProperty('opacity', String(fill));

        if (barTheme !== undefined) {
            setBarFilled(fill > 0.5);
        }

        if (Backdrop) {
            column.current?.style.setProperty('--settings-scroll', String(top));
        }
    };

    const targetValue = { target, shown: () => latestShown.current?.() };

    const labelOf = (id: string): string => sections.find((entry) => entry.id === id)?.label ?? id;

    const pick = (result: SettingsSearchResult): void => onNavigate({ section: result.section, target: result.id });

    return (
        <DialogRoot
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);

                if (!next) {
                    setQuery('');
                }
            }}
        >
            {/* The width steps down with the viewport: a narrower navigation on a tablet, and a menu of
                sections instead of the column where even that leaves the panes too little room. The
                height keeps the whole navigation in view where the screen allows it. */}
            <DialogPopup ref={ref} className={clsx('flex h-[min(840px,calc(100dvh-64px))] w-[1200px]', className)}>
                <Tabs.Root
                    value={meta.id}
                    onValueChange={(value) => onNavigate({ section: value as string })}
                    orientation="vertical"
                    className="flex min-h-0 min-w-0 grow max-[640px]:flex-col"
                >
                    <div className="flex w-58 shrink-0 flex-col gap-3.5 border-r border-border bg-surface bg-clip-padding px-3 py-4 max-[960px]:w-48 max-[640px]:w-auto max-[640px]:flex-row max-[640px]:items-center max-[640px]:border-r-0 max-[640px]:border-b">
                        {heading === undefined ? (
                            <DialogTitle className="px-2.5 pt-1 max-[640px]:pt-0">{name}</DialogTitle>
                        ) : (
                            <div className="flex shrink-0 items-center gap-2 px-2.5 pt-1 max-[640px]:pt-0">
                                <span className="flex shrink-0" aria-hidden>
                                    {heading}
                                </span>
                                <DialogTitle>{name}</DialogTitle>
                            </div>
                        )}
                        <div className="contents max-[640px]:hidden">
                            {search && <SearchField search={search} query={query} onQuery={setQuery} onPick={pick} />}
                            {searching ? (
                                <SearchResults search={search} query={query} labelOf={labelOf} onPick={pick} />
                            ) : (
                                <SettingsNav groups={groups} footer={footer} account={account} />
                            )}
                        </div>
                        <div className="min-w-0 grow min-[641px]:hidden">
                            <Select value={meta.id} items={items} onValueChange={(value) => onNavigate({ section: value })} label={t('settings.section')} />
                        </div>
                    </div>
                    {/* The header sits outside the panels: inside one it remounts on every section
                        change, which throws the keyboard's focus away mid-arrow-key. */}
                    <div ref={column} className={clsx('relative flex min-h-0 min-w-0 grow flex-col', Backdrop && 'isolate')}>
                        {Backdrop && (
                            <div key={meta.id} className="absolute inset-0 -z-10 overflow-hidden" aria-hidden>
                                <ErrorBoundary label={t('settings.failed')} compact>
                                    <LazyBoundary>
                                        <Backdrop />
                                    </LazyBoundary>
                                </ErrorBoundary>
                            </div>
                        )}
                        <div
                            className={clsx('flex min-w-0 items-start gap-4 px-8 pt-5.5 pb-4.5 max-[960px]:px-4', floating && 'absolute inset-x-0 top-0 z-10')}
                        >
                            {floating && (
                                // Keyed by section, so the next pane opens under a clear bar again.
                                <div
                                    key={meta.id}
                                    ref={barFill}
                                    className="absolute inset-0 -z-10 border-b border-border bg-surface-raised opacity-0"
                                    aria-hidden
                                />
                            )}
                            <div className="min-w-0 grow" data-theme={barFilled ? undefined : barTheme}>
                                <h2 className="text-lg font-semibold text-text">{meta.label}</h2>
                                <p className="mt-0.5 text-xs break-words text-text-muted">{meta.description}</p>
                            </div>
                            <div className="contents" data-theme={barFilled ? undefined : barTheme}>
                                <CloseButton label={t('settings.close')} dialog />
                            </div>
                        </div>
                        {/* The tabs of the pane in front (`SettingsTabs`), outside the panel so they stay while it scrolls. */}
                        <div ref={setTabSlot} className="shrink-0 px-8 pb-4.5 empty:hidden max-[960px]:px-4" />
                        <SettingsTargetContext value={targetValue}>
                            {sections.map((entry) => {
                                const Pane = entry.pane;
                                const Hero = entry.split ? undefined : entry.hero;

                                return (
                                    <Tabs.Panel
                                        key={entry.id}
                                        value={entry.id}
                                        keepMounted={false}
                                        className={clsx(
                                            'flex min-h-0 min-w-0 grow flex-col outline-none',
                                            // A split pane scrolls each of its sides itself.
                                            !entry.split && 'gap-7 px-8 pb-10 max-[960px]:px-4',
                                            // Under a hero the bar's fill marks the edge; a fade would wipe the hero out behind the clear bar.
                                            !entry.split && !Hero && 'scroll-fade-top pt-1'
                                        )}
                                        render={entry.split ? undefined : renderScrollingPanel}
                                        onScroll={(event) => {
                                            const top = event.currentTarget.scrollTop;
                                            event.currentTarget.toggleAttribute('data-fade-start', top > 0);
                                            onPaneScroll(top);
                                        }}
                                    >
                                        <ErrorBoundary label={t('settings.failed')} className="min-h-0 grow">
                                            {/* A split pane's tabs belong to its detail, which they would leave from up here. */}
                                            <SettingsTabSlotContext value={entry.split ? null : tabSlot}>
                                                <LazyBoundary>
                                                    {Hero && (
                                                        <div className="-mx-8 shrink-0 max-[960px]:-mx-4">
                                                            <Hero />
                                                        </div>
                                                    )}
                                                    <Pane />
                                                </LazyBoundary>
                                            </SettingsTabSlotContext>
                                        </ErrorBoundary>
                                    </Tabs.Panel>
                                );
                            })}
                        </SettingsTargetContext>
                    </div>
                </Tabs.Root>
                <DialogDescription className="sr-only">{meta.description}</DialogDescription>
            </DialogPopup>
        </DialogRoot>
    );
}
