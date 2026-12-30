import type { ChatQuote, ChatSkill } from '@adecore/agent-contracts';
import { messageOf } from '@adecore/ui';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { useEffect, useId, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost, type AccountRule, type HostSkill } from '../../../host/host';
import { useHostExpandingCommands } from '../../../host/host-hooks';
import { type Referable, type Referables } from '../../../host/references';
import { useChatScope } from '../../../scope';
import { useReportedModelsByProvider } from '../../../state/chats';
import { useProviderAccounts } from '../../../state/provider-accounts';
import { useProviders } from '../../../state/providers';
import { referenceSuggestions, referenceTokens } from '../../chat-references';
import { namesInPlace, type ChatDraft } from '../../drafts';
import { usableSlashCommands } from '../../guards';
import { rewritten } from '../../image-refs';
import {
    chipRanges,
    findMentionQuery,
    findReferenceQuery,
    findSkillQuery,
    insertMention,
    insertReference,
    insertSkill,
    insertToken,
    mentionPick,
    namedChipToken,
    NO_MENTION_SEARCH,
    presentReferences,
    queryOutsideChips,
    withNamedChips,
    withoutRanges,
    type MentionQuery,
    type MentionSearch,
    type NamedPick,
    type TextRange
} from '../../mentions';
import { accountSuggestions, modelSuggestions } from '../../tag-suggestions';
import type { ComposerInputHandle } from '../ComposerInput';
import { useNamedChipLookup, type NamedChipHome } from '../named-chip-look';
import { pastTexts } from './editor';
import { inCode } from './keys';
import { clampMenuIndex, composerMenuAria } from './menu-aria';
import { pointAt } from './quote-field';

const SEARCH_DEBOUNCE_MS = 80;
// What fits above the box without turning the picker into a file tree.
const MENTION_RESULTS = 8;
const REFERENCE_RESULTS = 20;

export type PromptDraft = Pick<ChatDraft, 'text' | 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'> & { quotes?: readonly ChatQuote[] };

interface PromptDraftBox<D extends PromptDraft> {
    draft: D;
    setDraft: Dispatch<SetStateAction<D>>;
    /* The mentions and skills default to the draft's own as last rendered. */
    setText(next: string, mentions?: string[], skills?: string[]): void;
}

export interface ComposerCommand {
    name: string;
    hint: string;
    local: boolean;
    expand?(args: string): Promise<string>;
    skill: boolean;
}

/* A row of the `$` menu; `host` is set for a skill of the host's own, which shows its title under its mark. */
interface SkillMatch {
    name: string;
    description: string;
    host: HostSkill | null;
}

interface PromptMenusInput<D extends PromptDraft> {
    draft: PromptDraftBox<D>;
    inputRef: RefObject<ComposerInputHandle | null>;
    /* Where `@` searches for files; null offers none. */
    cwd: string | null;
    skills: readonly ChatSkill[];
    /* False where only the host's own skills run, so a skill picked for another CLI is text. */
    runsSkills?: boolean;
    /* The host's own skills, offered above the CLI's. */
    hostSkills?: readonly HostSkill[];
    slashCommands: readonly string[];
    /* Commands the box runs itself, named in `composer.commands`; the rest go to the CLI as text. */
    localCommands?: readonly string[];
    /* The CLI reads `/goal`. */
    goals: boolean;
    providerName: string | undefined;
    referables: Referables;
    /* What `#` never offers, such as the chat the box writes in. */
    ownId?: string;
    /* The editor's accessible name. */
    label: string;
    /* What the project says of accounts, for the accounts `@` offers. */
    accountRule?: AccountRule | null;
    /* The chat the prompt is written in, whose account a model it names runs on. */
    home?: NamedChipHome | null;
}

const NO_COMMANDS: readonly string[] = [];
const NO_QUOTES: readonly ChatQuote[] = [];
const NO_HOST_SKILLS: readonly HostSkill[] = [];
const SKILL_RESULTS = 8;

/* The host's skills first, found by title or name, then the CLI's; a CLI skill under a host skill's name is the host's. */
function skillMatchesOf(query: string, skills: readonly ChatSkill[], hostSkills: readonly HostSkill[]): SkillMatch[] {
    const wanted = query.toLowerCase();
    const own = new Set(hostSkills.map((skill) => skill.name));

    const hosted = hostSkills
        .filter((skill) => skill.title.toLowerCase().includes(wanted) || skill.name.toLowerCase().includes(wanted))
        .map((skill) => ({ name: skill.name, description: skill.description, host: skill }));

    const cli = skills
        .filter((skill) => !own.has(skill.name) && skill.name.toLowerCase().includes(wanted))
        .map((skill) => ({ name: skill.name, description: skill.description, host: null }));

    return [...hosted, ...cli].slice(0, SKILL_RESULTS);
}

function sameQuery(left: MentionQuery | null, right: MentionQuery | null): boolean {
    return left?.start === right?.start && left?.query === right?.query;
}

/*
 * The pickers over a prompt: `/` for a command, `$` for a skill, `@` for a file and `#` for a view,
 * a node or a chat. One is open at a time, and the arrow keys and the editor's ARIA attributes
 * follow that one.
 */
export function usePromptMenus<D extends PromptDraft>({
    draft: { draft, setDraft, setText },
    inputRef,
    cwd,
    skills,
    runsSkills = true,
    hostSkills = NO_HOST_SKILLS,
    slashCommands,
    localCommands = NO_COMMANDS,
    goals,
    providerName,
    referables,
    ownId,
    label,
    accountRule = null,
    home = null
}: PromptMenusInput<D>) {
    const { t } = useTranslation('agent-chat');
    const scope = useChatScope();
    const { notify, searchFiles } = useChatHost();
    const [menuIndex, setMenuIndex] = useState(0);
    const [mention, setMention] = useState<MentionQuery | null>(null);
    const [referenceQuery, setReferenceQuery] = useState<MentionQuery | null>(null);
    const [skillQuery, setSkillQuery] = useState<MentionQuery | null>(null);
    // Where the answer starts that the caret is in, which is all a command in it is read from.
    const [answerAt, setAnswerAt] = useState<number | null>(null);
    const [searched, setSearched] = useState<MentionSearch>(NO_MENTION_SEARCH);
    const [searchFailed, setSearchFailed] = useState(false);
    // The commands follow from the text alone, so closing them has to be remembered until the text or the caret moves.
    const [commandsDismissed, setCommandsDismissed] = useState(false);
    const providers = useProviders((row) => row.providers);
    const accounts = useProviderAccounts((row) => row.accounts);
    const reportedOf = useReportedModelsByProvider();
    const namedLook = useNamedChipLookup(home);
    const text = draft.text;

    // Every keystroke inside an `@word` searches again; a slow answer must not overwrite a newer one.
    useEffect(() => {
        if (mention === null || cwd === null) {
            return;
        }

        let stale = false;

        const search = (): void => {
            if (searchFiles === null) {
                return;
            }

            const settle = (files: string[], failed: boolean): void => {
                if (!stale) {
                    setSearched({ query: mention.query, files });
                    setSearchFailed(failed);
                    setMenuIndex(0);
                }
            };

            searchFiles(scope.id, cwd, mention.query, MENTION_RESULTS).then(
                (files) => settle(files, false),
                () => settle([], true)
            );
        };

        // A bare `@` is not a keystroke in a query. It opens the list of what is there, at once.
        if (mention.query === '') {
            search();

            return () => {
                stale = true;
            };
        }

        const timer = setTimeout(search, SEARCH_DEBOUNCE_MS);

        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [scope, cwd, mention, searchFiles]);

    const { quotes = NO_QUOTES } = draft;
    const answer = quotes.find((quote) => quote.answer?.from === answerAt)?.answer;
    const start = answer?.from ?? 0;
    // A command stands alone: it is the whole message, or in a message with quotes the whole answer the caret is in.
    const typed = quotes.length === 0 ? text : text.slice(start, answer?.to ?? 0);
    const commandQuery = typed.startsWith('/') && !typed.includes('\n') ? typed.slice(1).trim().toLowerCase() : null;

    const hosted: ComposerCommand[] = useHostExpandingCommands().map((command) => ({
        name: command.name,
        hint: command.hint,
        local: false,
        skill: false,
        expand: command.expand
    }));

    // The menu closes at the first argument, so a command of the host with arguments is found by its first word.
    const typedName = /^\/(\S+)/.exec(typed)?.[1]?.toLowerCase();
    const typedExpanding = hosted.find((command) => command.name.toLowerCase() === typedName);

    // The text a picked command leaves is a change from outside, which resets neither the index nor the list by itself.
    const closeCommands = (): void => {
        setMenuIndex(0);
        setCommandsDismissed(true);
    };

    const expandInto = (command: ComposerCommand): void => {
        const args = typed.replace(/^\/\S*\s*/, '');
        closeCommands();

        // Only the command makes way: what was typed after it since stays, and a box that no longer holds it is left alone.
        void command
            .expand?.(args)
            .then((expanded) => {
                setDraft((current) =>
                    current.text.startsWith(typed, start)
                        ? { ...current, text: current.text.slice(0, start) + expanded + current.text.slice(start + typed.length) }
                        : current
                );

                // The caret goes to the end of a text set from outside, which is past the answer this one is in.
                if (answer !== undefined) {
                    moveCaret(start + expanded.length);
                }
            })
            .catch((e: unknown) => notify({ kind: 'error', title: t('composer.notice.expandFailed', { name: command.name }), description: messageOf(e) }));
    };

    const commandsOf = (query: string): ComposerCommand[] => {
        const known = new Set(skills.map((skill) => skill.name));
        const own = localCommands.map((name) => ({ name, hint: t(`composer.commands.${name}`), local: true, skill: false }));
        // Every CLI with goals reads `/goal`, also one that lists no commands of its own.
        const goal = goals ? [{ name: 'goal', hint: t('composer.commands.goal'), local: false, skill: false }] : [];

        const cli = usableSlashCommands([...slashCommands])
            .filter((name) => !localCommands.includes(name) && (!goals || name !== 'goal'))
            .map((name) => ({
                name,
                hint: known.has(name) ? t('composer.commands.skill') : t('composer.commands.cli', { cli: providerName ?? t('composer.commands.anyCli') }),
                local: false,
                skill: known.has(name)
            }));

        // Under a quote only what becomes text can stand; any other command has to be the whole message.
        const all: ComposerCommand[] = [...hosted, ...own, ...goal, ...cli];

        return all
            .filter((command) => command.name.toLowerCase().startsWith(query) && (quotes.length === 0 || command.expand !== undefined || command.skill))
            .slice(0, 8);
    };

    const commands = commandQuery === null ? [] : commandsOf(commandQuery);
    const skillMatches = skillQuery === null ? [] : skillMatchesOf(skillQuery.query, skills, hostSkills);

    const commandMenuOpen = commandQuery !== null && commands.length > 0 && !commandsDismissed;
    const skillMenuOpen = !commandMenuOpen && skillQuery !== null && skillMatches.length > 0;
    // Results belong to the query that asked for them; a closed picker shows none while the next answer is on its way.
    const files = mention === null || cwd === null ? [] : searched.files;
    const modelMatches = mention === null ? [] : modelSuggestions(providers, accounts, mention.query, reportedOf, accountRule, home);
    const accountMatches = mention === null ? [] : accountSuggestions(providers, accounts, accountRule, mention.query);
    const named: NamedPick[] = [...modelMatches, ...accountMatches];
    // Without files to search, `@` opens only once a model or an account matches.
    const mentionMenuOpen = !commandMenuOpen && !skillMenuOpen && mention !== null && (cwd !== null || named.length > 0);
    const mentionCount = files.length + named.length;
    // A host with nothing to point at keeps `#fff` out of the way rather than saying nothing matches.
    const offersReferences = referables.items.some((item) => !referables.chatsOnly || item.kind === 'chat');
    const referenceMenuOpen = !commandMenuOpen && !skillMenuOpen && !mentionMenuOpen && referenceQuery !== null && offersReferences;

    // What the editor draws as chips and the send checks are still in the text, under the name each was picked with.
    const referenceChips = referenceTokens([...draft.chats, ...draft.references], referables.items, draft.referenceNames).map((token) => {
        const item = referables.items.find((candidate) => candidate.id === token.id);

        return { ...token, kind: item?.kind ?? null, trail: item?.trail };
    });

    // Only what is still in the text: a pick a person deleted stays in the draft, and would stay out of the menu for good.
    const picked = presentReferences(withoutRanges(text, quotes), [...draft.chats, ...draft.references], referenceChips);
    const excluded = ownId === undefined ? picked : [ownId, ...picked];
    const referenceMatches = referenceMenuOpen ? referenceSuggestions(referables, referenceQuery.query, excluded, REFERENCE_RESULTS) : [];

    // The draft keeps every pick, so a skill is one again once the chat goes back to a CLI that runs it.
    const pickedSkills = runsSkills ? draft.skills : draft.skills.filter((name) => hostSkills.some((skill) => skill.name === name));

    // One menu is open at a time, so they share an id.
    const listId = useId();
    const menuOpen = commandMenuOpen || skillMenuOpen || mentionMenuOpen || referenceMenuOpen;
    const menuCount = commandMenuOpen ? commands.length : skillMenuOpen ? skillMatches.length : mentionMenuOpen ? mentionCount : referenceMatches.length;
    // The list can shrink under a stale index; every reader takes the one that still points at an option.
    const activeIndex = clampMenuIndex(menuIndex, menuCount);
    const inputAria = composerMenuAria({ label, listId, open: menuOpen, activeIndex, count: menuCount });

    /* Which picker the caret opens: `@` for a file, `$` for a skill, `#` for a reference, or none. In code a sigil is just text. */
    const trackTriggers = (value: string, selection: TextRange, state: EditorState): void => {
        setCommandsDismissed(false);
        setAnswerAt(pointAt(state, selection.from)?.answer.from ?? null);
        const empty = selection.from === selection.to;
        const tree = empty ? (ensureSyntaxTree(state, selection.from, 50) ?? syntaxTree(state)) : null;
        const caret = tree !== null && !inCode(tree, value, selection.from) ? selection.from : null;
        const chips = caret === null ? [] : withNamedChips(value, chipRanges(value, draft.mentions, pickedSkills, [], referenceChips));
        const skill = caret === null ? null : queryOutsideChips(findSkillQuery(value, caret), chips);
        setSkillQuery((current) => (sameQuery(current, skill) ? current : skill));
        const next = caret === null ? null : queryOutsideChips(findMentionQuery(value, caret), chips);
        setMention((current) => (sameQuery(current, next) ? current : next));
        const reference = caret === null ? null : queryOutsideChips(findReferenceQuery(value, caret), chips);
        setReferenceQuery((current) => (sameQuery(current, reference) ? current : reference));
    };

    // The inserted text reaches the editor with the render it causes, so the caret waits a frame for it.
    const moveCaret = (caret: number): void => {
        requestAnimationFrame(() => inputRef.current?.setCaret(caret));
    };

    const close = (): void => {
        setMention(null);
        setSkillQuery(null);
        setReferenceQuery(null);
    };

    /* Closes whichever picker is open, the commands included, until the person types or moves the caret. */
    const dismiss = (): void => {
        close();
        setCommandsDismissed(true);
    };

    const chooseMention = (path: string): void => {
        if (!mention) {
            return;
        }

        const result = insertMention(text, mention, path);
        setText(result.text, draft.mentions.includes(path) ? draft.mentions : [...draft.mentions, path]);
        setMention(null);
        moveCaret(result.caret);
    };

    /* A model or an account becomes its token, which a pattern finds again, so the draft keeps no list of them. */
    const chooseNamed = (pick: NamedPick): void => {
        if (!mention) {
            return;
        }

        const result = insertToken(text, mention, '', namedChipToken(pick.kind, pick.cli, pick.id, pick.account));
        setText(result.text);
        setMention(null);
        moveCaret(result.caret);
    };

    const chooseMentionAt = (index: number): void => {
        const pick = mention === null ? null : mentionPick(index, { query: searched.query, files }, mention.query, named);

        if (pick === null) {
            return;
        }

        if (pick.kind === 'file') {
            chooseMention(pick.path);
        } else {
            chooseNamed(pick);
        }
    };

    /*
     * A picked view, node or chat becomes a `#name` chip in the text. The draft keeps the name it was
     * spelled with, since a rename would otherwise unmake the chip. A chat goes apart, as `chats`.
     */
    const chooseReference = (item: Referable): void => {
        if (!referenceQuery) {
            return;
        }

        const result = insertReference(text, referenceQuery, item.name);

        if (item.read !== undefined) {
            const { start } = referenceQuery;
            const token = `#${item.name}`;
            let reading = true;
            setText(result.text);
            setReferenceQuery(null);
            requestAnimationFrame(() => reading && inputRef.current?.setCaret(result.caret));

            // The name holds the place of the content, so what is typed meanwhile stays and a box that was sent takes nothing.
            void item
                .read()
                .then((content) => {
                    reading = false;

                    setDraft((current) => {
                        const at = current.text.startsWith(token, start) ? start : current.text.indexOf(token);

                        return at === -1 ? current : { ...current, text: current.text.slice(0, at) + content + current.text.slice(at + token.length) };
                    });
                })
                .catch((e: unknown) => notify({ kind: 'error', title: t('attachments.unreadable', { name: item.name }), description: messageOf(e) }));

            return;
        }

        const { start } = referenceQuery;
        const { at } = rewritten(text, [{ from: start, to: start + 1 + referenceQuery.query.length }], () => `#${item.name} `);

        const editor = inputRef.current?.state() ?? null;

        const { tokens } = namesInPlace(
            { text, mentions: draft.mentions, skills: pickedSkills, quotes },
            {
                text: result.text,
                mentions: draft.mentions,
                skills: pickedSkills,
                quotes: quotes.map(({ from, to }) => ({ from: at(from), to: at(to) }))
            },
            { from: start, to: start + 1 + item.name.length },
            [{ id: item.id, name: item.name }],
            referenceChips,
            () => (editor === null ? text : pastTexts(editor))
        );

        const name = tokens[0]?.name ?? item.name;
        const named = insertReference(text, referenceQuery, name);
        const chat = item.kind === 'chat';

        const add = (ids: string[]): string[] => (ids.includes(item.id) ? ids : [...ids, item.id]);

        setDraft((current) => ({
            ...current,
            text: named.text,
            chats: chat ? add(current.chats) : current.chats,
            references: chat ? current.references : add(current.references),
            referenceNames: { ...current.referenceNames, [item.id]: name }
        }));

        setReferenceQuery(null);
        moveCaret(named.caret);
    };

    const chooseReferenceAt = (index: number): void => {
        const item = referenceMatches[index] ?? referenceMatches[0];

        if (item !== undefined) {
            chooseReference(item);
        }
    };

    /*
     * A picked skill becomes a `$name` chip in the text and a name on the send, which is what
     * dispatches it. The `/` menu lands here too, so both spellings end up on the same path.
     */
    const chooseSkill = (name: string): void => {
        const result = skillQuery
            ? insertSkill(text, skillQuery, name)
            : { text: `${text.slice(0, start)}$${name} ${text.slice(start + typed.length)}`, caret: start + name.length + 2 };
        setText(result.text, draft.mentions, draft.skills.includes(name) ? draft.skills : [...draft.skills, name]);
        setSkillQuery(null);
        moveCaret(result.caret);
    };

    /* A clicked command; Tab completes one with a space after it instead. */
    const pickCommand = (command: ComposerCommand): void => {
        if (command.expand !== undefined) {
            expandInto(command);

            return;
        }

        if (command.skill) {
            chooseSkill(command.name);

            return;
        }

        closeCommands();
        setText(`/${command.name}`);
        inputRef.current?.focus();
    };

    /* Tab on a command: a skill becomes its chip, any other is written out with a space for its arguments. */
    const completeCommand = (command: ComposerCommand): void => {
        if (command.expand !== undefined) {
            expandInto(command);

            return;
        }

        if (command.skill) {
            chooseSkill(command.name);

            return;
        }

        closeCommands();
        setText(`/${command.name} `);
    };

    /* The arrows walk an open picker round; true when the key was one of them. */
    const moveInMenu = (key: string, count: number): boolean => {
        if (key === 'ArrowDown') {
            setMenuIndex((i) => (i + 1) % count);

            return true;
        }

        if (key === 'ArrowUp') {
            setMenuIndex((i) => (i - 1 + count) % count);

            return true;
        }

        return false;
    };

    return {
        listId,
        activeIndex,
        inputAria,
        menuOpen,
        hasSkills: skills.length > 0 || hostSkills.length > 0,
        // While only chats can be pointed at, the hint that names views would promise what `#` does not open.
        offersViews: offersReferences && !referables.chatsOnly,
        skillNames: [...hostSkills.map((skill) => skill.name), ...skills.map((skill) => skill.name)],
        hostSkills,
        /* The skills of the draft that run in this chat. */
        pickedSkills,
        commandQuery,
        commands,
        typedExpanding,
        commandMenuOpen,
        skillMatches,
        skillMenuOpen,
        mention,
        mentionMenuOpen,
        mentionCount,
        files,
        searchFailed: cwd !== null && searchFailed,
        modelMatches,
        accountMatches,
        namedLook,
        referenceMenuOpen,
        referenceMatches,
        referables,
        referenceChips,
        setMenuIndex,
        trackTriggers,
        close,
        dismiss,
        chooseMention,
        chooseNamed,
        chooseMentionAt,
        chooseReference,
        chooseReferenceAt,
        chooseSkill,
        expandInto,
        pickCommand,
        completeCommand,
        moveInMenu
    };
}

export type PromptMenus = ReturnType<typeof usePromptMenus>;
