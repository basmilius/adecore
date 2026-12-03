import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import { ChevronDown, X } from 'lucide-react';
import { Children, createContext, isValidElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { withClass } from '../class-name.ts';
import { formatNumber } from '../format/number.ts';
import { Icon } from '../Icon.tsx';
import { IconButton } from '../IconButton.tsx';
import { MenuItem, MenuPopup, MenuRoot, MenuTrigger } from '../menu/parts.tsx';
import type { PartProps } from '../part-props.ts';
import { Pill } from '../Pill.tsx';
import { shownTabs } from './overflow.ts';

export type TabsValue = string | number | null;

interface Selection {
    value: TabsValue;
    select(value: TabsValue): void;
}

const SelectionContext = createContext<Selection>({ value: null, select: () => {} });

/* Whether a part is drawn in the menu of tabs that do not fit, where a count goes to the end of its row. */
const InMenuContext = createContext(false);

/* The underline sits over the strip's border rather than above it, without a negative margin that would make the strip scroll. */
const TAB =
    'relative flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-text-muted hover:text-text data-[active]:text-text data-[disabled]:opacity-50 after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 data-[active]:after:bg-text';

const MORE = clsx(TAB, 'ml-auto data-[popup-open]:text-text');

/* A tab as a key in a bar, for tabs that share a toolbar with buttons and must not read as the tabs of a pane under it. */
const PILL =
    'relative flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-text-muted hover:bg-surface-hover hover:text-text data-[active]:bg-surface-active data-[active]:text-text data-[disabled]:opacity-50 has-[button]:pr-1';

const PILL_MORE = clsx(PILL, 'ml-auto data-[popup-open]:bg-surface-active data-[popup-open]:text-text');

export type TabsVariant = 'line' | 'pill';

const VariantContext = createContext<TabsVariant>('line');

const STYLES = {
    line: { strip: 'gap-4 border-b border-border', list: 'items-end gap-4', row: 'gap-4', tab: TAB, more: MORE },
    pill: { strip: 'gap-1', list: 'items-center gap-1', row: 'gap-1', tab: PILL, more: PILL_MORE }
} as const;

/* `Value` is what the caller's tabs hold, so a handler typed for those values fits. */
export type TabsRootProps<Value extends TabsValue = TabsValue> = Omit<PartProps<'div'>, 'defaultValue'> & {
    value?: Value;
    defaultValue?: Value;
    onValueChange?(value: NoInfer<Value>): void;
};

/* Holds the picked tab itself, uncontrolled or not, so a tab picked from the menu of the strip changes it too. */
export function TabsRoot<Value extends TabsValue = TabsValue>({ value, defaultValue, onValueChange, ...props }: TabsRootProps<Value>) {
    const [own, setOwn] = useState<TabsValue>(defaultValue ?? 0);
    const controlled = value !== undefined;
    const current = controlled ? value : own;
    // The latest handler without a new context for every render of a parent that writes it inline.
    const latest = useRef(onValueChange);

    useLayoutEffect(() => {
        latest.current = onValueChange;
    });

    const select = (next: TabsValue): void => {
        if (!controlled) {
            setOwn(next);
        }

        // The tabs under this root are the caller's, so a picked value is one of theirs.
        latest.current?.(next as Value);
    };

    const selection = { value: current, select };

    return (
        <SelectionContext value={selection}>
            <BaseTabs.Root value={current} onValueChange={(next) => selection.select(next)} {...props} />
        </SelectionContext>
    );
}

export type TabsListProps = PartProps<'div'> & {
    /* On the strip, which runs the width of the pane; padding here insets the tabs from its edges. */
    className?: string;

    /*
     * Only the list and its keyboard behavior, with the caller's `className` on it: no strip, no menu of tabs that do
     * not fit, and `start`, `end`, `after`, `variant` and `overflow` do nothing. For a row of tabs that draws itself.
     */
    unstyled?: boolean;

    /* Picks a tab as the arrow keys reach it, rather than on Enter or Space. */
    activateOnFocus?: boolean;

    /* Drawn before the tabs, such as what they are the views of. It keeps its own width, like `end`. */
    start?: ReactNode;

    /* Drawn after the tabs, such as a button that adds one. It keeps its own width: the tabs fit in what is left. */
    end?: ReactNode;

    /* Like `end`, but right beside the last tab instead of at the end of the strip, so it moves with the tabs. */
    after?: ReactNode;

    /* `line` underlines the picked tab over the strip's border; `pill` fills it, for tabs in a toolbar. */
    variant?: TabsVariant;

    /* What happens to tabs that do not fit: a "More" menu at the end of the strip, or a row that scrolls sideways. */
    overflow?: 'menu' | 'scroll';
};

const sameIndices = (left: readonly number[] | null, right: readonly number[]): boolean =>
    left !== null && left.length === right.length && left.every((index, at) => index === right[at]);

export function TabsList({ unstyled = false, start, end, after, variant, overflow, ...props }: TabsListProps) {
    if (unstyled) {
        return <BaseTabs.List {...props} />;
    }

    return <TabsStrip start={start} end={end} after={after} variant={variant} overflow={overflow} {...props} />;
}

/*
 * Every tab is measured in a row nobody sees, so the strip knows what fits before it draws. The tabs
 * are the direct children, since the menu repeats what a tab holds.
 */
function TabsStrip({ className, children, start, end, after, variant = 'line', overflow = 'menu', ...props }: Omit<TabsListProps, 'unstyled'>) {
    const style = STYLES[variant];
    const { t } = useTranslation('ui');
    const { value, select } = useContext(SelectionContext);
    const strip = useRef<HTMLDivElement>(null);
    const measure = useRef<HTMLDivElement>(null);
    const head = useRef<HTMLDivElement>(null);
    const tail = useRef<HTMLDivElement>(null);
    const beside = useRef<HTMLDivElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const scrolls = overflow === 'scroll';
    const [edges, setEdges] = useState({ start: false, end: false });
    // Null until the first measure, which runs before the first paint.
    const [shown, setShown] = useState<number[] | null>(null);

    const tabs = Children.toArray(children).filter((child): child is ReactElement<TabsTabProps> => isValidElement(child) && child.type === TabsTab);

    const kept = tabs.flatMap((tab, index) => (tab.props.value === value || tab.props.pinned === true ? [index] : []));

    useLayoutEffect(() => {
        const host = strip.current;
        const row = measure.current;

        if (scrolls || !host || !row) {
            return;
        }

        const fit = (): void => {
            const style = getComputedStyle(host);
            const gap = parseFloat(style.columnGap) || 0;

            const taken = [head.current, beside.current, tail.current].reduce(
                (sum, part) => (part === null ? sum : sum + part.getBoundingClientRect().width + gap),
                0
            );

            const room = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - taken;
            const cells = [...row.children].map((cell) => cell.getBoundingClientRect().width);
            const more = cells.pop() ?? 0;
            const next = shownTabs(cells, room, parseFloat(getComputedStyle(row).columnGap) || 0, more, kept);
            setShown((current) => (sameIndices(current, next) ? current : next));
        };

        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(host);
        observer.observe(row);

        for (const part of [head.current, beside.current, tail.current]) {
            if (part !== null) {
                observer.observe(part);
            }
        }

        return () => observer.disconnect();
    });

    // A picked tab that scrolled out of sight comes back into it, wherever it was picked from. Only the strip
    // moves: `scrollIntoView` would scroll every ancestor too, such as a thread that holds a block of tabs.
    useEffect(() => {
        const row = list.current;
        const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');

        if (!scrolls || !row || !tab) {
            return;
        }

        const strip = row.getBoundingClientRect();
        const picked = tab.getBoundingClientRect();

        if (picked.left < strip.left) {
            row.scrollLeft -= strip.left - picked.left;
        } else if (picked.right > strip.right) {
            row.scrollLeft += picked.right - strip.right;
        }
    }, [scrolls, value]);

    useEffect(() => {
        const row = list.current;

        if (!scrolls || !row) {
            return;
        }

        const measure = (): void => {
            const start = row.scrollLeft > 0;
            const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
            setEdges((current) => (current.start === start && current.end === end ? current : { start, end }));
        };

        measure();
        row.addEventListener('scroll', measure, { passive: true });
        const observer = new ResizeObserver(measure);
        observer.observe(row);

        for (const tab of row.children) {
            observer.observe(tab);
        }

        return () => {
            row.removeEventListener('scroll', measure);
            observer.disconnect();
        };
    });

    // A mouse wheel only turns vertically, and on a row that scrolls sideways that is the way it should turn.
    useEffect(() => {
        const row = list.current;

        if (!scrolls || !row) {
            return;
        }

        const onWheel = (event: WheelEvent): void => {
            if (!event.deltaX && event.deltaY) {
                row.scrollLeft += event.deltaY;
            }
        };

        row.addEventListener('wheel', onWheel, { passive: true });

        return () => row.removeEventListener('wheel', onWheel);
    }, [scrolls]);

    const visible = shown === null ? tabs : shown.map((index) => tabs[index]!);
    const hidden = shown === null ? [] : tabs.filter((_, index) => !shown.includes(index));

    const more = (
        <>
            {t('tabs.more')}
            <Icon icon={ChevronDown} size={14} />
        </>
    );

    return (
        <VariantContext value={variant}>
            <div ref={strip} className={clsx('relative flex items-center', style.strip, className)}>
                {start !== undefined && start !== null && (
                    <div ref={head} className="flex shrink-0 items-center gap-1">
                        {start}
                    </div>
                )}
                <BaseTabs.List
                    ref={list}
                    className={clsx('flex min-w-0', style.list, scrolls && 'tabs-scroll scroll-fade-x')}
                    data-fade-start={scrolls && edges.start ? '' : undefined}
                    data-fade-end={scrolls && edges.end ? '' : undefined}
                    {...props}
                >
                    {visible}
                </BaseTabs.List>
                {hidden.length > 0 && (
                    <MenuRoot>
                        <MenuTrigger className={style.more}>{more}</MenuTrigger>
                        <MenuPopup align="end" className="min-w-48">
                            <InMenuContext value>
                                {hidden.map((tab) => (
                                    <MenuItem key={tab.key} disabled={tab.props.disabled} onClick={() => select(tab.props.value)}>
                                        {tab.props.children}
                                    </MenuItem>
                                ))}
                            </InMenuContext>
                        </MenuPopup>
                    </MenuRoot>
                )}
                {after !== undefined && after !== null && (
                    <div ref={beside} className="flex shrink-0 items-center gap-1">
                        {after}
                    </div>
                )}
                {end !== undefined && end !== null && (
                    <div ref={tail} className={clsx('flex shrink-0 items-center gap-1', hidden.length === 0 && 'ml-auto')}>
                        {end}
                    </div>
                )}
                {!scrolls && (
                    <div ref={measure} aria-hidden inert className={clsx('pointer-events-none invisible absolute top-0 left-0 flex', style.row)}>
                        {tabs.map((tab) => (
                            <span key={tab.key} className={style.tab}>
                                {tab.props.children}
                                {tab.props.onClose !== undefined && tab.props.pinned !== true && <span className="size-5 shrink-0" />}
                            </span>
                        ))}
                        <span className={style.more}>{more}</span>
                    </div>
                )}
            </div>
        </VariantContext>
    );
}

type TabProps = PartProps<'button'>;

export type TabsTabProps = TabProps & {
    value: TabsValue;
    disabled?: boolean;

    /* Makes the tab closable: a close button in it, a middle click, and Delete or Backspace while the tab has focus. */
    onClose?(): void;

    /* Keeps the tab in the strip, never in the menu, and leaves it unclosable even with `onClose`. */
    pinned?: boolean;

    /* Keeps only the tab's behavior, for a tab that draws itself and its picked state (`data-active`). */
    unstyled?: boolean;
};

/* The close button stays out of the tab order, so a closable tab is still one stop; the keys close it from the tab itself. */
export function TabsTab({ className, onClose, pinned = false, unstyled = false, children, ...props }: TabsTabProps) {
    const { t } = useTranslation('ui');
    const tab = STYLES[useContext(VariantContext)].tab;

    if (unstyled) {
        return (
            <BaseTabs.Tab className={className} {...props}>
                {children}
            </BaseTabs.Tab>
        );
    }

    if (pinned || onClose === undefined) {
        return (
            <BaseTabs.Tab className={withClass(tab, className)} data-pinned={pinned ? '' : undefined} {...props}>
                {children}
            </BaseTabs.Tab>
        );
    }

    const { onKeyDown, onAuxClick, onMouseDown, ...rest } = props;

    const handleKeyDown = (e: Parameters<NonNullable<TabProps['onKeyDown']>>[0]): void => {
        onKeyDown?.(e);

        if (!e.defaultPrevented && e.target === e.currentTarget && (e.key === 'Delete' || e.key === 'Backspace')) {
            e.preventDefault();
            onClose();
        }
    };

    // A middle press starts autoscroll on some platforms; the release is what closes.
    const handleMouseDown = (e: Parameters<NonNullable<TabProps['onAuxClick']>>[0]): void => {
        onMouseDown?.(e);

        if (e.button === 1) {
            e.preventDefault();
        }
    };

    const handleAuxClick = (e: Parameters<NonNullable<TabProps['onAuxClick']>>[0]): void => {
        onAuxClick?.(e);

        if (!e.defaultPrevented && e.button === 1) {
            e.preventDefault();
            onClose();
        }
    };

    return (
        <BaseTabs.Tab
            nativeButton={false}
            render={<div />}
            className={withClass(tab, className)}
            onKeyDown={handleKeyDown}
            onMouseDown={handleMouseDown}
            onAuxClick={handleAuxClick}
            {...rest}
        >
            {children}
            <IconButton
                icon={X}
                size="2xs"
                label={t('tabs.close')}
                tabIndex={-1}
                onClick={(e) => {
                    e.stopPropagation();
                    onClose();
                }}
            />
        </BaseTabs.Tab>
    );
}

export type TabsPanelProps = PartProps<'div'> & {
    value: TabsValue;

    /* Keeps the panel in the DOM while another tab is picked, hidden, so what it holds survives the switch. */
    keepMounted?: boolean;
};

export function TabsPanel(props: TabsPanelProps) {
    return <BaseTabs.Panel {...props} />;
}

export type TabsCountProps = Omit<PartProps<'span'>, 'children'> & {
    value: number;
};

/* Nothing at zero: an empty view needs no number to say so. */
export function TabsCount({ value, render, className, ref, ...props }: TabsCountProps) {
    const inMenu = useContext(InMenuContext);

    const element = useRender({
        render,
        ref,
        defaultTagName: 'span',
        props: {
            ...props,
            children: <Pill className="tabular-nums">{formatNumber(value)}</Pill>,
            className: clsx('inline-flex shrink-0', inMenu && 'ml-auto', className)
        }
    });

    return value === 0 ? null : element;
}
