import { isModHeld, matchesShortcut } from '@adecore/ui';
import { indentLess, indentMore, insertNewline } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { ChatHost } from '../../../host/host';
import type { ComposerSend } from '../../composer-send';
import { isImeKey } from '../../ime-key';
import type { ChatSendKey } from '../../send-key';
import { STASH_SHORTCUT } from '../../stash';
import { pageTimeline } from '../../timeline-scroll';
import { enterAction, inCode, inFenceBody, inOpenFence, listItemAt, recallDirection, tabSpaces } from './keys';
import { arrowPastPoints, deleteAtQuestion, leaveAnswer, openPoint, quotesOf } from './quote-field';
import type { ComposerMenus } from './use-composer-menus';
import type { PromptHistory } from './use-prompt-history';
import type { PromptSuggestion } from './use-prompt-suggestion';

const SEND_HOW: Readonly<Record<'send' | 'send-alternate' | 'send-and-new', ComposerSend>> = {
    send: 'default',
    'send-alternate': 'alternate',
    'send-and-new': 'and-new'
};

interface KeyHandlerInput {
    chatId: string;
    host: Pick<ChatHost, 'isApplePlatform' | 'isAppShortcut' | 'openNewChat'>;
    sendKey: ChatSendKey;
    text: string;
    menus: ComposerMenus;
    history: PromptHistory;
    noteKey(e: KeyboardEvent): void;
    suggestion: PromptSuggestion | null;
    toggleStash(): void;
    /* `picks` is false for an Enter with a modifier, which sends the text and not the command the open menu points at. */
    submit(how: ComposerSend, picks: boolean): void;
    /* Puts back what the composer held before a queued message was opened to edit; false when none was. */
    cancelEdit(): boolean;
    /* Holds an Enter back once while points have no answer; true when it did. */
    holdPoints(): boolean;
    /* Whether an Enter is held, which sends Tab to the first point without an answer. */
    pointsHeld: boolean;
    /* Lets go of the place held for files that are still being read; false when none is. */
    cancelImport(): boolean;
}

/* In a fence Tab indents like a code editor; anywhere else it keeps moving the focus. */
function indentInFence(e: KeyboardEvent, view: EditorView): boolean {
    const { state } = view;
    const { from, to, head } = state.selection.main;
    const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);

    if (!inFenceBody(tree, state.doc.toString(), head)) {
        return false;
    }

    // Handled even when there is nothing to outdent, so Shift+Tab never throws the focus out of a block.
    if (e.shiftKey) {
        indentLess(view);
    } else if (from !== to) {
        indentMore(view);
    } else {
        view.dispatch(state.replaceSelection(tabSpaces(head - state.doc.lineAt(head).from)), { scrollIntoView: true, userEvent: 'input' });
    }

    return true;
}

function isPlain(e: KeyboardEvent): boolean {
    return !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
}

/* Escape closes an open picker, and only that: the box or the dialog around it stays. True when it did. */
export function closeMenu(e: KeyboardEvent, menus: ComposerMenus): boolean {
    if (e.key !== 'Escape' || !menus.menuOpen) {
        return false;
    }

    menus.dismiss();
    e.stopPropagation();

    return true;
}

/* The keys an open picker takes: the arrows walk it, and Tab (or Enter, outside the commands) picks. */
export function pickInMenu(e: KeyboardEvent, menus: ComposerMenus): boolean {
    const { activeIndex } = menus;
    // With a modifier, Tab walks the focus backward or belongs to the system, and Enter adds a line or sends, so neither picks.
    const plain = isPlain(e);
    const plainTab = plain && e.key === 'Tab';
    const picks = plainTab || (plain && e.key === 'Enter');

    if (menus.commandMenuOpen) {
        if (menus.moveInMenu(e.key, menus.commands.length)) {
            return true;
        }

        if (plainTab) {
            menus.completeCommand(menus.commands[activeIndex]!);

            return true;
        }
    }

    if (menus.skillMenuOpen) {
        if (menus.moveInMenu(e.key, menus.skillMatches.length)) {
            return true;
        }

        if (picks) {
            menus.chooseSkill((menus.skillMatches[activeIndex] ?? menus.skillMatches[0]!).name);

            return true;
        }
    }

    if (menus.mentionMenuOpen && menus.mentionCount > 0) {
        if (menus.moveInMenu(e.key, menus.mentionCount)) {
            return true;
        }

        if (picks) {
            menus.chooseMentionAt(activeIndex);

            return true;
        }
    }

    if (menus.referenceMenuOpen && menus.referenceMatches.length > 0) {
        if (menus.moveInMenu(e.key, menus.referenceMatches.length)) {
            return true;
        }

        if (picks) {
            menus.chooseReferenceAt(activeIndex);

            return true;
        }
    }

    return false;
}

function dispatched(view: EditorView, spec: TransactionSpec | null): boolean {
    if (spec !== null) {
        view.dispatch(spec);
    }

    return spec !== null;
}

/* The keys that mean something of their own beside a question: Tab goes to the next point to answer, and a delete selects before it removes. */
function pointKey(e: KeyboardEvent, view: EditorView, held: boolean): boolean {
    const { state } = view;

    if (e.key === 'Tab' && isPlain(e)) {
        return dispatched(view, held ? openPoint(state) : openPoint(state, state.selection.main.head));
    }

    return (e.key === 'Backspace' || e.key === 'Delete') && !state.readOnly && dispatched(view, deleteAtQuestion(state, e.key, e.repeat));
}

function enter(e: KeyboardEvent, view: EditorView, { host, sendKey, menus, submit, holdPoints }: KeyHandlerInput): boolean {
    const { state } = view;
    const { from, to, head } = state.selection.main;
    // Parsed to the end, since the fence that closes the block can sit after the caret.
    const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
    const line = state.doc.lineAt(head);
    const list = from === to && !inCode(tree, state.doc.toString(), head) ? listItemAt(line.text) : null;

    const action = enterAction(
        { shift: e.shiftKey, mod: isModHeld(e, host.isApplePlatform()), alt: e.altKey },
        {
            inOpenFence: inOpenFence(tree, head),
            list,
            column: head - line.from,
            sendKey,
            multiline: state.doc.lines > 1,
            startsNewChat: host.openNewChat !== null
        }
    );

    if (action === 'newline') {
        // An empty line in an answer that asks for another leaves the answer.
        return (!inOpenFence(tree, head) && dispatched(view, leaveAnswer(state))) || insertNewline(view);
    }

    if (action === 'continue-list') {
        if (list) {
            view.dispatch({
                changes: { from: head, insert: `\n${list.next}` },
                selection: { anchor: head + 1 + list.next.length },
                scrollIntoView: true,
                userEvent: 'input'
            });
        }

        return true;
    }

    if (action === 'leave-list') {
        view.dispatch({ changes: { from: line.from, to: line.to }, selection: { anchor: line.from }, userEvent: 'delete' });

        return true;
    }

    // An Enter on a command fills it in, which sends nothing in a message with points.
    const command = menus.commandMenuOpen || menus.typedExpanding !== undefined;

    if (action === 'send' && isPlain(e) && !command && holdPoints()) {
        return true;
    }

    submit(SEND_HOW[action], isPlain(e));

    return true;
}

/* Runs before the editor's own keymap; true means the key is handled and its default prevented. */
export function composerKeyHandler(input: KeyHandlerInput): (e: KeyboardEvent, view: EditorView) => boolean {
    const { chatId, host, text, history, suggestion } = input;

    return (e, view) => {
        input.noteKey(e);

        // Escape leaves the node, unless it first has a picker to close, an edit to cancel, a predicted prompt to wave off or a recalled one to put back.
        if (e.key === 'Escape' && !isImeKey(e)) {
            if (closeMenu(e, input.menus)) {
                return true;
            }

            if (input.cancelEdit()) {
                e.stopPropagation();

                return true;
            }

            if (suggestion !== null) {
                suggestion.dismiss();
                e.stopPropagation();

                return true;
            }

            if (!history.leave()) {
                return false;
            }

            e.stopPropagation();

            return true;
        }

        // The app's own shortcuts stay the app's while you type: Mod+Shift+Enter would otherwise send as well.
        if (host.isAppShortcut(e)) {
            return false;
        }

        e.stopPropagation();

        // A key inside an IME composition belongs to the composition, Enter and the arrows included.
        if (isImeKey(e)) {
            return false;
        }

        // Reading back through a long answer should not mean leaving the box you are typing in.
        if (e.key === 'PageUp' || e.key === 'PageDown') {
            return pageTimeline(chatId, e.key === 'PageUp' ? -1 : 1);
        }

        if (matchesShortcut(STASH_SHORTCUT, e, host.isApplePlatform())) {
            input.toggleStash();

            return true;
        }

        if (pickInMenu(e, input.menus)) {
            return true;
        }

        // While a paste is still being read, the undo key takes back that paste and nothing typed before it.
        if (e.key.toLowerCase() === 'z' && isModHeld(e, host.isApplePlatform()) && !e.shiftKey && !e.altKey && input.cancelImport()) {
            return true;
        }

        if (e.key === 'Tab' && !e.altKey && !e.metaKey && !e.ctrlKey && indentInFence(e, view)) {
            return true;
        }

        if (pointKey(e, view, input.pointsHeld)) {
            return true;
        }

        if (e.key === 'Tab' && isPlain(e) && suggestion !== null) {
            suggestion.accept();

            return true;
        }

        if (e.key === 'Enter') {
            return enter(e, view, input);
        }

        const { from, to } = view.state.selection.main;
        const first = quotesOf(view.state)[0];
        const start = first?.from === 0 ? first.answer.from : 0;
        const direction = recallDirection({ key: e.key, text, from, to, start, recalled: history.recalled(text) });

        return (direction !== null && history.recall(direction)) || (isPlain(e) && !view.state.readOnly && dispatched(view, arrowPastPoints(view, e.key)));
    };
}
