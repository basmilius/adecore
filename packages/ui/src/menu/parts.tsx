import {
    createMenuController,
    Menu as EngineMenu,
    MenuCheckboxItem as EngineCheckboxItem,
    MenuContent as EngineContent,
    MenuContextTrigger as EngineContextTrigger,
    MenuGroup as EngineGroup,
    MenuGroupLabel as EngineGroupLabel,
    MenuItem as EngineItem,
    MenuItemIndicator as EngineItemIndicator,
    MenuRadioGroup as EngineRadioGroup,
    MenuRadioItem as EngineRadioItem,
    MenuSub as EngineSub,
    MenuSubContent as EngineSubContent,
    MenuSubTrigger as EngineSubTrigger,
    MenuTrigger as EngineTrigger,
    type MenuController
} from '@ui-sdk/react/menu';
import { Separator as EngineSeparator } from '@ui-sdk/react/separator';
import clsx from 'clsx';
import { Check, ChevronRight, type LucideIcon } from 'lucide-react';
import {
    createContext,
    useContext,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type ComponentProps,
    type KeyboardEvent,
    type PointerEvent,
    type ReactNode,
    type Ref
} from 'react';
import { createPortal } from 'react-dom';
import { withClass } from '../class-name.ts';
import { changeDetailsOf, flag, focusTargetOf, placementOf, popupContainer, useRender, renderWith, useEngineStyles } from '../engine.ts';
import { Icon } from '../Icon.tsx';
import { mergeRefs } from '../merge-refs.ts';
import { skipBuiltInHandler, type FocusTarget, type OpenProps, type PartProps, type PopupPlacement } from '../part-props.ts';
import { splitPlacement } from '../placement.ts';
import { PopupSurface } from '../popup-surface.tsx';
import { Tooltip } from '../Tooltip.tsx';

/* Where a popup opens from decides where it goes when a call site says nothing. */
type MenuKind = 'menu' | 'context' | 'submenu';

const MenuKindContext = createContext<MenuKind>('menu');

/* What the root says about the rows and the trigger under it. */
interface MenuSettings {
    readonly disabled: boolean;
    readonly highlightItemOnHover: boolean;
}

const MenuSettingsContext = createContext<MenuSettings>({ disabled: false, highlightItemOnHover: true });

/* Whether a part sits in the popup of a menu, where a row may carry a context menu of its own. */
const InMenuContext = createContext(false);

type EngineRootProps = Omit<ComponentProps<typeof EngineMenu>, 'children'>;

/*
 * A context menu on a row of another menu. The engine's menu would wrap the row and claim it, so a radio row
 * would lose its group; instead the engine's menu wraps only the popup, and the trigger reaches it by controller.
 */
interface NestedContextMenu {
    readonly controller: MenuController;
    readonly root: EngineRootProps;
}

const NestedContextMenuContext = createContext<NestedContextMenu | null>(null);

/* A context menu opens at the pointer, which the engine already knows. The engine lines a submenu's first row up with the row that opened it. */
const PLACEMENT: Record<MenuKind, PopupPlacement> = {
    menu: { side: 'bottom', align: 'start', sideOffset: 6 },
    context: {},
    submenu: { sideOffset: 4 }
};

/* It takes the line height of the row it sits in. */
export const MENU_LABEL = 'px-2.5 pt-1.5 pb-0.5 text-xs/[inherit] text-text-faint';

/* A trailing hint in a row: what the item does to something else, never a shortcut. A shortcut stays a `Kbd`, which `.menu-item` already pushes to the right. */
const MENU_HINT = 'ml-auto pl-3 text-xs/[inherit] text-text-faint';

/* The negative margin buys back the popup's 4px of padding, so the line runs its whole width. */
const MENU_SEPARATOR = '-mx-1 my-1 h-px bg-border-soft';

interface OpenState {
    readonly open: boolean;
    readonly disabled?: boolean;
}

/* `data-popup-open` on a trigger while its popup is open. */
const triggerRender = (tag: string, render: PartProps<'div'>['render'], pressed: boolean) =>
    renderWith<OpenState>(tag, render, (state) => ({
        'data-popup-open': flag(state.open),
        'data-pressed': pressed ? flag(state.open) : undefined,
        'data-disabled': flag(state.disabled)
    }));

export interface MenuRootProps extends OpenProps {
    disabled?: boolean;

    /* Off for a menu whose rows highlight only from the keys, such as one whose rows hold controls of their own. */
    highlightItemOnHover?: boolean;
}

export function MenuRoot({ onOpenChange, disabled = false, highlightItemOnHover = true, ...props }: MenuRootProps) {
    useEngineStyles();

    return (
        <MenuKindContext value="menu">
            <MenuSettingsContext value={{ disabled, highlightItemOnHover }}>
                <EngineMenu onOpenChange={(open, details) => onOpenChange?.(open, changeDetailsOf(details))} {...props} />
            </MenuSettingsContext>
        </MenuKindContext>
    );
}

export interface ContextMenuRootProps extends OpenProps {
    disabled?: boolean;
}

export function ContextMenuRoot({ onOpenChange, disabled = false, children, ...props }: ContextMenuRootProps) {
    const inMenu = useContext(InMenuContext);
    const [controller] = useState(() => (inMenu ? createMenuController() : null));

    useEngineStyles();

    const root: EngineRootProps = { ...props, onOpenChange: (open, details) => onOpenChange?.(open, changeDetailsOf(details)) };

    return (
        <MenuKindContext value="context">
            <MenuSettingsContext value={{ disabled, highlightItemOnHover: true }}>
                {controller === null ? (
                    <EngineMenu {...root}>{children}</EngineMenu>
                ) : (
                    <NestedContextMenuContext value={{ controller, root }}>{children}</NestedContextMenuContext>
                )}
            </MenuSettingsContext>
        </MenuKindContext>
    );
}

export interface MenuSubmenuRootProps extends OpenProps {
    disabled?: boolean;
}

export function MenuSubmenuRoot({ onOpenChange, disabled = false, ...props }: MenuSubmenuRootProps) {
    const settings = useContext(MenuSettingsContext);

    return (
        <MenuKindContext value="submenu">
            <MenuSettingsContext value={{ ...settings, disabled }}>
                <EngineSub onOpenChange={(open, details) => onOpenChange?.(open, changeDetailsOf(details))} {...props} />
            </MenuSettingsContext>
        </MenuKindContext>
    );
}

export type MenuTriggerProps = PartProps<'button'> & {
    disabled?: boolean;
};

export function MenuTrigger({ disabled, render, ...props }: MenuTriggerProps) {
    const settings = useContext(MenuSettingsContext);

    return <EngineTrigger disabled={disabled || settings.disabled} render={triggerRender('button', render, true)} {...props} />;
}

/* The area a right click opens the menu in. */
export type ContextMenuTriggerProps = PartProps<'div'>;

export function ContextMenuTrigger(props: ContextMenuTriggerProps) {
    const settings = useContext(MenuSettingsContext);
    const nested = useContext(NestedContextMenuContext);

    if (nested !== null) {
        return <NestedContextMenuTrigger nested={nested} disabled={settings.disabled} {...props} />;
    }

    return <EngineContextTrigger disabled={settings.disabled} {...props} render={triggerRender('div', props.render, false)} />;
}

/* The right clicks a nested trigger hands its own area, so the engine's handler on it hears them. */
const forwarded = new WeakSet<Event>();

/*
 * The engine puts a trigger's children under its context menu; drawn into the area from here instead, a row
 * keeps the menu it sits in. React then walks a right click on the row past the area, so the area hears a copy.
 */
function NestedContextMenuTrigger({
    nested,
    disabled,
    render,
    children,
    ref,
    onContextMenu,
    ...props
}: ContextMenuTriggerProps & { nested: NestedContextMenu; disabled: boolean }) {
    const [area, setArea] = useState<HTMLElement | null>(null);

    useLayoutEffect(() => {
        if (area === null) {
            return undefined;
        }

        const forward = (event: MouseEvent): void => {
            if (event.target === area || forwarded.has(event)) {
                return;
            }

            const copy = new MouseEvent('contextmenu', event);
            forwarded.add(copy);
            area.dispatchEvent(copy);

            // What the menu handled, the menus around it must not open as well.
            if (copy.defaultPrevented) {
                event.preventDefault();
            }
        };

        area.addEventListener('contextmenu', forward);

        return () => area.removeEventListener('contextmenu', forward);
    }, [area]);

    return (
        <>
            <EngineContextTrigger
                controller={nested.controller}
                disabled={disabled}
                render={triggerRender('div', render, false)}
                onContextMenu={(event) => {
                    onContextMenu?.(event);

                    // The row's own click goes on to the menus around it; its copy stops here.
                    if (forwarded.has(event.nativeEvent)) {
                        event.stopPropagation();
                    }
                }}
                {...props}
                ref={mergeRefs(setArea, ref)}
            />
            {area !== null && createPortal(children, area)}
        </>
    );
}

export type MenuPopupProps = PartProps<'div'> &
    PopupPlacement & {
        finalFocus?: FocusTarget;
    };

export function MenuPopup({ className, ref, render, finalFocus, onKeyDown, ...props }: MenuPopupProps) {
    const kind = useContext(MenuKindContext);
    const nested = useContext(NestedContextMenuContext);
    const defaults = PLACEMENT[kind];
    const [placement, popupProps] = splitPlacement(props);
    const [popup, setPopup] = useState<HTMLElement | null>(null);
    const Content = kind === 'submenu' ? EngineSubContent : EngineContent;

    // A letter typed into an open menu finds a row, and a shortcut of the window must not hear it as well.
    const keepTyping = (event: KeyboardEvent<HTMLDivElement>): void => {
        onKeyDown?.(event);

        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.stopPropagation();
        }
    };

    const content = (
        <InMenuContext value>
            <Content
                {...placementOf({
                    ...placement,
                    side: placement.side ?? defaults.side,
                    align: placement.align ?? defaults.align,
                    sideOffset: placement.sideOffset ?? defaults.sideOffset
                })}
                container={popupContainer()}
                finalFocus={focusTargetOf(finalFocus, () => popup)}
                ref={mergeRefs(setPopup, ref)}
                className={withClass('menu-popup', className)}
                render={(engineProps, state) => (
                    <PopupSurface {...engineProps} open={state.open} tag="div" callerRender={render} state={state} layer scrollbars />
                )}
                onKeyDown={keepTyping}
                {...popupProps}
            />
        </InMenuContext>
    );

    if (kind !== 'context' || nested === null) {
        return content;
    }

    return (
        <NestedContextMenuContext value={null}>
            <EngineMenu controller={nested.controller} {...nested.root}>
                {content}
            </EngineMenu>
        </NestedContextMenuContext>
    );
}

type ItemLook = {
    /* Keeps only the item's behavior, for a swatch, a link or a segment that draws itself and its own highlight. */
    unstyled?: boolean;
};

/*
 * Typing in an open menu moves to the first row whose text starts with the letters, read from the
 * row's `label` or else its rendered text. The space JSX keeps between an icon and the name
 * (`<Icon /> {name}`) draws nothing in a row laid out with a gap, but it would start that text and
 * keep the row from ever matching. A row whose text starts with something other than its name,
 * such as initials before it, sets `label`.
 */
function withoutLeadingSpace(children: ReactNode): ReactNode {
    if (typeof children === 'string') {
        return children.trimStart();
    }

    if (!Array.isArray(children)) {
        return children;
    }

    let reached = false;

    return children.map((child: ReactNode) => {
        if (reached || typeof child !== 'string') {
            return child;
        }

        const trimmed = child.trimStart();
        reached = trimmed !== '';

        return trimmed;
    });
}

type ItemBehavior = {
    disabled?: boolean;

    /* What typing in the open menu matches, when the row's text starts with something else. */
    label?: string;

    /* Off to keep the menu open after the row is picked. */
    closeOnClick?: boolean;
};

/*
 * What every row adds to the engine's: Enter and Space click the row, so a caller's `onClick` runs for
 * the keys too, and a menu that highlights from the keys alone keeps the pointer from moving it.
 */
function useRowBehavior(onPointerMove: ((event: PointerEvent<HTMLDivElement>) => void) | undefined) {
    const row = useRef<HTMLDivElement | null>(null);
    const { highlightItemOnHover } = useContext(MenuSettingsContext);

    return {
        ref: row,
        onSelect: (event: Event) => {
            if (event.type === 'click' || row.current === null) {
                return;
            }

            // The click this sends picks the row once more, and that one closes the menu.
            event.preventDefault();
            row.current.click();
        },
        onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
            onPointerMove?.(event);

            if (!highlightItemOnHover) {
                skipBuiltInHandler(event);
            }
        }
    };
}

type MenuItemProps = PartProps<'div'> & ItemBehavior & ItemLook;

export function MenuItem({ unstyled = false, closeOnClick, className, ref, onPointerMove, children, ...props }: MenuItemProps) {
    const row = useRowBehavior(onPointerMove);

    return (
        <EngineItem
            className={unstyled ? className : withClass('menu-item', className)}
            closeOnSelect={closeOnClick}
            {...props}
            ref={mergeRefs(row.ref, ref)}
            onSelect={row.onSelect}
            onPointerMove={row.onPointerMove}
        >
            {unstyled ? children : withoutLeadingSpace(children)}
        </EngineItem>
    );
}

export interface MenuCheckProps {
    /* One of several is a bare tick; on or off is a tick in an outlined box, which says the row can be off. */
    kind: 'radio' | 'checkbox';

    /* Only for a row that is not a radio or checkbox item, and so has no indicator of its own. */
    checked?: boolean;

    className?: string;
    ref?: Ref<HTMLSpanElement>;
}

/* One line of the row tall, so a row with a second line keeps the tick beside its first. */
export function MenuCheck({ kind, checked, className, ref }: MenuCheckProps) {
    const tick = <Icon icon={Check} size={kind === 'radio' ? 14 : 12} />;
    const indicator = checked !== undefined ? checked && tick : <EngineItemIndicator className="flex">{tick}</EngineItemIndicator>;

    return (
        <span ref={ref} className={clsx('grid h-lh w-4 shrink-0 place-items-center', className)}>
            {kind === 'checkbox' ? <span className="grid h-4 w-4 place-items-center rounded border border-border-strong">{indicator}</span> : indicator}
        </span>
    );
}

type Indicator = {
    /* Where the tick or the box sits: before the label, or at the end of the row, for an option that reads as a label with its control after it. */
    indicator?: 'start' | 'end';
};

type MenuCheckboxItemProps = PartProps<'div'> &
    ItemBehavior &
    ItemLook &
    Indicator & {
        checked?: boolean;
        onCheckedChange?(checked: boolean): void;
    };

const checkRow = (kind: MenuCheckProps['kind'], unstyled: boolean, indicator: Indicator['indicator'], children: ReactNode) =>
    unstyled ? (
        children
    ) : (
        <>
            {indicator === 'start' && <MenuCheck kind={kind} />}
            {withoutLeadingSpace(children)}
            {indicator === 'end' && <MenuCheck kind={kind} className="ml-auto" />}
        </>
    );

/* `data-checked` or `data-unchecked` on a checkbox or radio row. */
const checkedRender = (render: PartProps<'div'>['render']) =>
    renderWith<{ checked: boolean }>('div', render, (state) => ({ 'data-checked': flag(state.checked), 'data-unchecked': flag(!state.checked) }));

export function MenuCheckboxItem({
    unstyled = false,
    indicator = 'start',
    closeOnClick,
    onCheckedChange,
    className,
    render,
    onPointerMove,
    children,
    ...props
}: MenuCheckboxItemProps) {
    const value = useId();
    const row = useRowBehavior(onPointerMove);

    return (
        <EngineCheckboxItem
            value={value}
            className={unstyled ? className : withClass('menu-item', className)}
            closeOnSelect={closeOnClick}
            onCheckedChange={onCheckedChange === undefined ? undefined : (checked) => onCheckedChange(checked)}
            render={checkedRender(render)}
            onPointerMove={row.onPointerMove}
            {...props}
        >
            {checkRow('checkbox', unstyled, indicator, children)}
        </EngineCheckboxItem>
    );
}

/* The engine's radio rows hold text: a value that is not one becomes a key that stays the same for as long as the value lives. */
const objectKeys = new WeakMap<object, string>();
let objectCount = 0;

function radioKeyOf(value: unknown): string {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
        return `${typeof value}:${String(value)}`;
    }

    let key = objectKeys.get(value);

    if (key === undefined) {
        key = `object:${objectCount++}`;
        objectKeys.set(value, key);
    }

    return key;
}

/* The values of a group's rows by their keys, so a pick reports the value the row was given. */
const RadioValuesContext = createContext<Map<string, unknown> | null>(null);

export type MenuRadioGroupProps = Omit<PartProps<'div'>, 'defaultValue'> & {
    value?: unknown;
    onValueChange?(value: unknown): void;
};

export function MenuRadioGroup({ value, onValueChange, ...props }: MenuRadioGroupProps) {
    const [values] = useState(() => new Map<string, unknown>());

    return (
        <RadioValuesContext value={values}>
            <EngineRadioGroup
                value={value === undefined ? undefined : radioKeyOf(value)}
                onValueChange={(next) => {
                    if (values.has(next)) {
                        onValueChange?.(values.get(next));
                    }
                }}
                {...props}
            />
        </RadioValuesContext>
    );
}

type MenuRadioItemProps = PartProps<'div'> &
    ItemBehavior &
    ItemLook &
    Indicator & {
        value: unknown;
    };

export function MenuRadioItem({
    value,
    unstyled = false,
    indicator = 'start',
    closeOnClick,
    className,
    render,
    onPointerMove,
    children,
    ...props
}: MenuRadioItemProps) {
    const values = useContext(RadioValuesContext);
    const key = radioKeyOf(value);
    const row = useRowBehavior(onPointerMove);

    useLayoutEffect(() => {
        values?.set(key, value);

        return () => {
            values?.delete(key);
        };
    }, [values, key, value]);

    return (
        <EngineRadioItem
            value={key}
            className={unstyled ? className : withClass('menu-item', className)}
            closeOnSelect={closeOnClick}
            render={checkedRender(render)}
            onPointerMove={row.onPointerMove}
            {...props}
        >
            {checkRow('radio', unstyled, indicator, children)}
        </EngineRadioItem>
    );
}

type SubmenuTriggerProps = PartProps<'div'> & {
    disabled?: boolean;

    /* The chevron at the end of the row that says it opens more. Off for a row that carries a hint there instead. */
    chevron?: boolean;
};

/* `data-popup-open` while its submenu is open. */
const submenuRender = (render: PartProps<'div'>['render']) => renderWith<OpenState>('div', render, (state) => ({ 'data-popup-open': flag(state.open) }));

export function MenuSubmenuTrigger({ className, children, chevron = true, disabled, render, ...props }: SubmenuTriggerProps) {
    const settings = useContext(MenuSettingsContext);

    return (
        <EngineSubTrigger className={withClass('menu-item', className)} disabled={disabled || settings.disabled} render={submenuRender(render)} {...props}>
            {withoutLeadingSpace(children)}
            {chevron && <Icon icon={ChevronRight} size={14} className="ml-auto text-text-faint" />}
        </EngineSubTrigger>
    );
}

export type MenuRowProps = PartProps<'div'>;

/* Its first item is the row, every `RowAction` and `RowSubmenuTrigger` after it an item of its own, so the arrow keys reach each. */
export function MenuRow({ render, className, ref, ...props }: MenuRowProps) {
    return useRender({ render, ref, defaultTagName: 'div', props: { role: 'group', ...props, className: clsx('menu-row', className) } });
}

type RowButton = {
    icon: LucideIcon;

    /* The button's accessible name. Unlike the `label` of an item, typing never lands on the button. */
    label: string;

    /* Classes for the icon rather than the button, such as a fill. The size stays the row's. */
    iconClassName?: string;
};

export type MenuRowActionProps = Omit<PartProps<'div'>, 'children'> & Omit<ItemBehavior, 'label'> & RowButton;

/* A button in a `Menu.Row` that acts at once, named by its tooltip. `closeOnClick={false}` keeps the menu open. */
export function MenuRowAction({ icon, label, iconClassName, className, ...props }: MenuRowActionProps) {
    return (
        <Tooltip label={label} name>
            <MenuItem className={withClass('menu-row-action', className)} {...props}>
                <Icon icon={icon} size={14} className={iconClassName} />
            </MenuItem>
        </Tooltip>
    );
}

export type MenuRowSubmenuTriggerProps = Omit<PartProps<'div'>, 'children'> & { disabled?: boolean } & RowButton;

/* No tooltip: the submenu opens on the same hover and says what the button holds. */
export function MenuRowSubmenuTrigger({ icon, label, iconClassName, className, disabled, render, ...props }: MenuRowSubmenuTriggerProps) {
    const settings = useContext(MenuSettingsContext);

    return (
        <EngineSubTrigger
            className={withClass('menu-item menu-row-action', className)}
            aria-label={label}
            disabled={disabled || settings.disabled}
            render={submenuRender(render)}
            {...props}
        >
            <Icon icon={icon} size={14} className={iconClassName} />
        </EngineSubTrigger>
    );
}

export type MenuSeparatorProps = PartProps<'div'>;

/* Also right between two groups of rows in a popover that reads as a menu. */
export function MenuSeparator({ className, ...props }: MenuSeparatorProps) {
    return <EngineSeparator className={withClass(MENU_SEPARATOR, className)} {...props} />;
}

export type MenuGroupProps = PartProps<'div'>;

export function MenuGroup(props: MenuGroupProps) {
    return <EngineGroup {...props} />;
}

type MenuGroupLabelProps = PartProps<'div'> & {
    /* Leaves the label's type and padding out, for a group that lays out its own heading. */
    unstyled?: boolean;
};

export function MenuGroupLabel({ unstyled = false, className, ...props }: MenuGroupLabelProps) {
    return <EngineGroupLabel className={unstyled ? className : withClass(MENU_LABEL, className)} {...props} />;
}

export type MenuLabelProps = PartProps<'div'>;

/* A label above rows that are not a `Menu.Group` of their own, such as a row of swatches. */
export function MenuLabel({ render, className, ref, ...props }: MenuLabelProps) {
    return useRender({ render, ref, defaultTagName: 'div', props: { ...props, className: clsx(MENU_LABEL, className) } });
}

export type MenuHintProps = PartProps<'span'>;

export function MenuHint({ render, className, ref, ...props }: MenuHintProps) {
    return useRender({ render, ref, defaultTagName: 'span', props: { ...props, className: clsx(MENU_HINT, className) } });
}
