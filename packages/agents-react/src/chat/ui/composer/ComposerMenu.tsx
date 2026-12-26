import { FileIcon, Icon, Menu, MiddleTruncate, ScrollArea } from '@adecore/ui';
import clsx from 'clsx';
import { SquareSlash, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MarkGlyph } from '../../../agents/AgentIcon';
import { CliMark } from '../../../agents/AgentModelLabel';
import { useChatHost } from '../../../host/host';
import type { Referable } from '../../../host/references';
import { referenceDepth } from '../../chat-references';
import type { AccountSuggestion, ModelSuggestion } from '../../tag-suggestions';
import { ModelMarks } from '../ModelMarks';
import { referenceGlyph } from '../reference-icons';
import { optionIdOf } from './menu-aria';
import type { ComposerMenus as Menus } from './use-composer-menus';

function splitPath(path: string): { name: string; dir: string } {
    const slash = path.lastIndexOf('/');

    return slash < 0 ? { name: path, dir: '' } : { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

interface OptionProps {
    menus: Menus;
    index: number;
    className: string;
    onPick(): void;
    children: ReactNode;
}

/* A row of a picker. The focus stays in the editor, which names the active row through `aria-activedescendant`. */
function MenuOption({ menus, index, className, onPick, children }: OptionProps) {
    return (
        <button
            id={optionIdOf(menus.listId, index)}
            role="option"
            aria-selected={index === menus.activeIndex}
            tabIndex={-1}
            data-active={index === menus.activeIndex}
            className={clsx('cursor-row flex w-full gap-2 rounded-md px-2 py-1 text-left text-xs text-text-muted', className)}
            onMouseEnter={() => menus.setMenuIndex(index)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onPick}
        >
            {children}
        </button>
    );
}

function CommandMenu({ menus }: { menus: Menus }) {
    const { t } = useTranslation('agent-chat');

    return (
        <div id={menus.listId} role="listbox" aria-label={t('composer.menu.commands')} className="border-b border-border px-1.5 py-1.5">
            {menus.commands.map((command, index) => (
                <MenuOption key={command.name} menus={menus} index={index} className="items-center" onPick={() => menus.pickCommand(command)}>
                    <Icon icon={command.skill ? Zap : SquareSlash} size={12} className={clsx('shrink-0', command.skill ? 'text-skill' : 'text-text-faint')} />
                    <span className="font-mono text-text">/{command.name}</span>
                    <span className="text-text-faint">{command.hint}</span>
                </MenuOption>
            ))}
        </div>
    );
}

function SkillMenu({ menus }: { menus: Menus }) {
    const { t } = useTranslation('agent-chat');

    return (
        <div id={menus.listId} role="listbox" aria-label={t('composer.menu.skills')} className="border-b border-border px-1.5 py-1.5">
            {menus.skillMatches.map((skill, index) => (
                <MenuOption key={skill.name} menus={menus} index={index} className="items-center" onPick={() => menus.chooseSkill(skill.name)}>
                    {skill.host === null ? (
                        <>
                            <Icon icon={Zap} size={12} className="shrink-0 text-skill" />
                            <span className="shrink-0 font-mono text-text">${skill.name}</span>
                        </>
                    ) : (
                        <>
                            <MarkGlyph mark={skill.host.icon} size={12} decorative className="shrink-0 text-skill" />
                            <span className="shrink-0 text-text">{skill.host.title}</span>
                        </>
                    )}
                    {skill.description !== '' && <span className="min-w-0 truncate text-text-faint">{skill.description}</span>}
                </MenuOption>
            ))}
        </div>
    );
}

/* The CLI's mark of a model or account row, in the color of the account it runs on, as its chip wears it. */
function NamedMark({ menus, pick }: { menus: Menus; pick: ModelSuggestion | AccountSuggestion }) {
    const { color } = menus.namedLook(pick.kind, pick.cli, pick.id, pick.account);

    return (
        <span className="flex shrink-0" style={color === undefined ? undefined : { color }}>
            <CliMark kind={pick.cli} size={14} />
        </span>
    );
}

function MentionMenu({ menus, query }: { menus: Menus; query: string }) {
    const { t } = useTranslation('agent-chat');
    const { listId, files, modelMatches, accountMatches, mentionCount } = menus;
    const filesLabelId = `${listId}-files`;
    const modelsLabelId = `${listId}-models`;
    const accountsLabelId = `${listId}-accounts`;
    const sectioned = modelMatches.length + accountMatches.length > 0;
    // A label for the files only where it says something: the folder's own list, or files beside other sections.
    const filesLabel = query === '' ? t('composer.mentions.here') : sectioned ? t('composer.mentions.files') : null;
    // Models and accounts come first, so the files the query also finds never push them out of sight.
    const accountsFrom = modelMatches.length;
    const filesFrom = accountsFrom + accountMatches.length;

    return (
        <div className="border-b border-border px-1.5 py-1.5">
            {mentionCount > 0 && (
                <div id={listId} role="listbox" aria-label={t('composer.menu.mentions')}>
                    {modelMatches.length > 0 && (
                        <div role="group" aria-labelledby={modelsLabelId}>
                            <Menu.Label id={modelsLabelId}>{t('composer.mentions.models')}</Menu.Label>
                            {modelMatches.map((match, index) => (
                                <MenuOption
                                    key={`${match.cli}:${match.account ?? ''}/${match.id}`}
                                    menus={menus}
                                    index={index}
                                    className="items-center"
                                    onPick={() => menus.chooseNamed(match)}
                                >
                                    <NamedMark menus={menus} pick={match} />
                                    <span className="truncate text-text">
                                        {match.accountName !== undefined && <span className="text-text-muted">{`${match.accountName} / `}</span>}
                                        {match.model.name}
                                    </span>
                                    <ModelMarks model={match.model} />
                                </MenuOption>
                            ))}
                        </div>
                    )}
                    {accountMatches.length > 0 && (
                        <div role="group" aria-labelledby={accountsLabelId}>
                            <Menu.Label id={accountsLabelId}>{t('composer.mentions.accounts')}</Menu.Label>
                            {accountMatches.map((match, index) => (
                                <MenuOption
                                    key={`${match.cli}/${match.id}`}
                                    menus={menus}
                                    index={accountsFrom + index}
                                    className="items-center"
                                    onPick={() => menus.chooseNamed(match)}
                                >
                                    <NamedMark menus={menus} pick={match} />
                                    <span className="truncate text-text">{match.name}</span>
                                    <span className="truncate text-text-faint">{match.provider.name}</span>
                                </MenuOption>
                            ))}
                        </div>
                    )}
                    {files.length > 0 && (
                        <div role="group" {...(filesLabel === null ? { 'aria-label': t('composer.mentions.files') } : { 'aria-labelledby': filesLabelId })}>
                            {filesLabel !== null && <Menu.Label id={filesLabelId}>{filesLabel}</Menu.Label>}
                            {files.map((path, index) => {
                                const { name, dir } = splitPath(path);

                                return (
                                    <MenuOption
                                        key={path}
                                        menus={menus}
                                        index={filesFrom + index}
                                        className="items-center"
                                        onPick={() => menus.chooseMention(path)}
                                    >
                                        <FileIcon path={path} size={14} />
                                        <span className="truncate font-mono text-text">{name}</span>
                                        {dir && <MiddleTruncate text={dir} tooltip={false} className="text-text-faint" />}
                                    </MenuOption>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
            {(menus.searchFailed || mentionCount === 0) && (
                <div className="px-2 py-1 text-xs text-text-faint">
                    {menus.searchFailed ? t('composer.mentions.failed') : query ? t('composer.mentions.noMatch') : t('composer.mentions.empty')}
                </div>
            )}
        </div>
    );
}

/* The views, nodes and chats a `#` offers, what stands on this canvas first, each with its kind or what tells it apart. */
function ReferenceMenu({ menus }: { menus: Menus }) {
    const { t } = useTranslation('agent-chat');
    const { ReferenceIcon } = useChatHost();
    const { listId, referenceMatches } = menus;

    const groups = new Map<string, Referable[]>();

    for (const item of referenceMatches) {
        const key = item.section?.id ?? item.group;
        groups.set(key, [...(groups.get(key) ?? []), item]);
    }

    return (
        <ScrollArea className="max-h-96 border-b border-border" viewportClassName="px-1.5 py-1.5">
            {referenceMatches.length > 0 ? (
                <div id={listId} role="listbox" aria-label={t('composer.menu.references')}>
                    {[...groups].map(([key, items]) => (
                        <div key={key} role="group" aria-labelledby={`${listId}-${key}`}>
                            <Menu.Label id={`${listId}-${key}`} className="flex items-center gap-1.5">
                                {items[0]?.section === undefined ? (
                                    t(`composer.references.${items[0]?.group ?? 'views'}`)
                                ) : (
                                    <>
                                        {referenceGlyph(ReferenceIcon, { id: items[0].section.id, kind: 'project', size: 14, className: 'shrink-0' })}
                                        <span className="truncate font-semibold text-text">{items[0].section.name}</span>
                                        {items[0].section.current === true && (
                                            <span className="ml-auto shrink-0 pl-2 font-normal">{t('composer.references.currentProject')}</span>
                                        )}
                                    </>
                                )}
                            </Menu.Label>
                            {items.map((item) => {
                                const index = referenceMatches.indexOf(item);
                                const depth = referenceDepth(item, items);

                                return (
                                    <MenuOption
                                        key={item.id}
                                        menus={menus}
                                        index={index}
                                        className={clsx('items-center', depth === 1 && 'pl-6', depth > 1 && 'pl-10')}
                                        onPick={() => menus.chooseReference(item)}
                                    >
                                        {referenceGlyph(ReferenceIcon, { id: item.id, kind: item.kind, size: 14, className: 'shrink-0 text-text-faint' })}
                                        <span className="truncate text-text">{item.name}</span>
                                    </MenuOption>
                                );
                            })}
                        </div>
                    ))}
                </div>
            ) : (
                <div className="px-2 py-1 text-xs text-text-faint">{t('composer.references.noMatch')}</div>
            )}
        </ScrollArea>
    );
}

/* Whichever picker the caret opened, over the box. */
export function ComposerMenu({ menus }: { menus: Menus }) {
    if (menus.commandMenuOpen) {
        return <CommandMenu menus={menus} />;
    }

    if (menus.skillMenuOpen) {
        return <SkillMenu menus={menus} />;
    }

    if (menus.mentionMenuOpen && menus.mention !== null) {
        return <MentionMenu menus={menus} query={menus.mention.query} />;
    }

    if (menus.referenceMenuOpen) {
        return <ReferenceMenu menus={menus} />;
    }

    return null;
}
