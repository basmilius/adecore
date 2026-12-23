import type { ChatSkill } from '@adecore/agent-contracts';
import { Surface } from '@adecore/ui';
import clsx from 'clsx';
import { useLayoutEffect, useRef, type ReactNode, type SetStateAction } from 'react';
import { useChatHost, type HostSkill } from '../../host/host';
import type { Referables } from '../../host/references';
import { isImeKey } from '../ime-key';
import { chipDecorations } from './composer/chips';
import { ComposerBox } from './composer/ComposerBox';
import { ComposerMenu } from './composer/ComposerMenu';
import { pickInMenu } from './composer/key-handler';
import { pointSurface, pressSurface } from './composer/surface';
import { usePromptMenus, type PromptDraft } from './composer/use-prompt-menus';
import { ComposerInput, type ComposerInputHandle } from './ComposerInput';

interface PromptEditorProps {
    value: PromptDraft;
    onChange(next: PromptDraft): void;
    /* The editor's accessible name; a label element cannot point at the editable element. */
    label: string;
    placeholder: string;
    skills: readonly ChatSkill[];
    /* The host's own skills, offered above the CLI's. */
    hostSkills?: readonly HostSkill[];
    /* What the CLI answers after `/`, besides `/goal` where `goals` is set. */
    slashCommands?: readonly string[];
    goals?: boolean;
    /* Where `@` searches for files; null offers none. */
    cwd: string | null;
    referables: Referables;
    providerName?: string;
    disabled?: boolean;
    /* A row under the text, such as `RunSettings`. With it the field is drawn as the composer's card. */
    footer?: ReactNode;
    className?: string;
}

const NO_COMMANDS: readonly string[] = [];

// The picker hangs under the field, so in a form that scrolls it can open past the edge.
function showWhole(picker: HTMLElement | null): void {
    picker?.scrollIntoView({ block: 'nearest' });
}

/*
 * A prompt written now and sent later, as a form field: the composer's editor with its pickers and chips,
 * without a chat behind it. The host hands in what the CLI it goes to has, and keeps what was picked.
 */
export function PromptEditor({
    value,
    onChange,
    label,
    placeholder,
    skills,
    hostSkills,
    slashCommands = NO_COMMANDS,
    goals = false,
    cwd,
    referables,
    providerName,
    disabled = false,
    footer,
    className
}: PromptEditorProps) {
    const host = useChatHost();
    const inputRef = useRef<ComposerInputHandle>(null);
    // A pick writes twice in one event (the text, then what it picked), and the second must build on the first.
    const latest = useRef(value);

    useLayoutEffect(() => {
        latest.current = value;
    }, [value]);

    const setDraft = (action: SetStateAction<PromptDraft>): void => {
        const next = typeof action === 'function' ? action(latest.current) : action;
        latest.current = next;
        onChange(next);
    };

    const setText = (next: string, mentions = value.mentions, chosen = value.skills): void => {
        setDraft((current) => ({ ...current, text: next, mentions, skills: chosen }));
    };

    const menus = usePromptMenus({
        draft: { draft: value, setDraft, setText },
        inputRef,
        cwd,
        skills,
        hostSkills,
        slashCommands,
        goals,
        providerName,
        referables,
        label
    });

    const extensions = chipDecorations({
        mentions: value.mentions,
        skills: value.skills,
        references: menus.referenceChips,
        referenceIcon: host.ReferenceIcon,
        named: menus.namedLook,
        hostSkills: menus.hostSkills
    });

    const onKeyDown = (e: KeyboardEvent): boolean => {
        if (isImeKey(e)) {
            return false;
        }

        // Escape closes the picker, and only that: the dialog around the field stays.
        if (e.key === 'Escape' && menus.menuOpen) {
            menus.close();
            e.stopPropagation();

            return true;
        }

        // Enter adds a line here rather than sending, so on a command it completes like Tab.
        if (e.key === 'Enter' && menus.commandMenuOpen) {
            menus.completeCommand(menus.commands[menus.activeIndex]!);

            return true;
        }

        return pickInMenu(e, menus);
    };

    const boxed = footer !== undefined;

    const input = (
        <ComposerInput
            ref={inputRef}
            dictationToolbar={null}
            className={clsx('composer-input prompt-editor select-text text-sm leading-normal text-text', boxed && 'in-box')}
            value={value.text}
            placeholder={placeholder}
            disabled={disabled}
            tabbable
            extensions={extensions}
            aria={menus.inputAria}
            onChange={(text, selection, state) => {
                setText(text);
                menus.setMenuIndex(0);
                menus.trackTriggers(text, selection, state);
            }}
            onSelectionChange={menus.trackTriggers}
            onBlur={menus.close}
            onKeyDown={onKeyDown}
        />
    );

    return (
        <div className={clsx('relative', className)}>
            {/* Over the form under the field, not inside it, so what a person types never moves while the picker opens and closes. */}
            {menus.menuOpen && (
                <Surface ref={showWhole} className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg bg-clip-padding *:border-b-0">
                    <ComposerMenu menus={menus} />
                </Surface>
            )}
            {boxed ? (
                <ComposerBox
                    footer={footer}
                    className={clsx(!disabled && 'data-[text-cursor]:cursor-text')}
                    onPointerOver={pointSurface}
                    onMouseDown={(event) => !disabled && pressSurface(event, inputRef.current)}
                >
                    {input}
                </ComposerBox>
            ) : (
                <div className="field h-auto overflow-hidden p-0 focus-ring-within">{input}</div>
            )}
        </div>
    );
}
