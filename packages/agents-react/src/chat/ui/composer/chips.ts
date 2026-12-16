import { isChatImage, type AgentKind, type ChatAttachmentUpload } from '@adecore/agent-contracts';
import { syntaxTree } from '@codemirror/language';
import { Facet, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { createElement, Fragment, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MarkGlyph } from '../../../agents/AgentIcon';
import { CliMark } from '../../../agents/AgentModelLabel';
import type { HostSkill, ReferenceIconProps } from '../../../host/host';
import type { ReferableKind, ReferenceStep } from '../../../host/references';
import { tokenOf } from '../../image-refs';
import { chipRanges, namedChipParts, withNamedChips, type ReferenceToken } from '../../mentions';
import { useUploadThumbnail } from '../../thumbnails';
import { CHIP_IN_EDITOR, MENTION_TONE, REFERENCE_TONE, SKILL_TONE, TOKEN_ICON_IN_EDITOR } from '../chips';
import { FileChip, ImageChip } from '../ImageChip';
import type { NamedChipLook, NamedChipLookup } from '../named-chip-look';
import { referenceGlyph } from '../reference-icons';
import { ReferenceTrail } from '../ReferenceTrail';
import { codeRanges } from './editor';
import { imagesOf, pillsOf } from './image-field';

interface ChipChoices {
    mentions: string[];
    skills: string[];
    /* Null for a kind the host no longer names, which draws the chip without its mark. */
    references?: ReadonlyArray<ReferenceToken & { kind: ReferableKind | null; trail?: readonly ReferenceStep[] }>;
    /* The host's mark of a reference, which the editor draws outside the host's provider. */
    referenceIcon?: ComponentType<ReferenceIconProps> | null;
    /* How a model or an account reads; without it a named chip shows its id. */
    named?: NamedChipLookup | null;
    /* The host's own skills, whose chips show their title under the host's mark. */
    hostSkills?: readonly HostSkill[];
    /* The file whose pills are lit, by its key, and where a pill says the pointer is on it or left it. */
    images?: { lit: string | null; onLit(key: string | null): void };
}

const NO_CHOICES: ChipChoices = { mentions: [], skills: [] };

const choices = Facet.define<ChipChoices, ChipChoices>({ combine: (values) => values[0] ?? NO_CHOICES });

const mentionMark = Decoration.mark({ class: `${MENTION_TONE} ${CHIP_IN_EDITOR}` });
const skillMark = Decoration.mark({ class: `${SKILL_TONE} ${CHIP_IN_EDITOR}` });
// Inclusive at the start, so the pill opens before the mark of the kind that replaces its `#` and holds it.
const referenceMark = Decoration.mark({ class: `${REFERENCE_TONE} ${CHIP_IN_EDITOR}`, inclusiveStart: true });

const roots = new WeakMap<HTMLElement, Root>();

class ReferenceIcon extends WidgetType {
    readonly id: string;
    readonly kind: ReferableKind;
    readonly hostIcon: ComponentType<ReferenceIconProps> | null;
    readonly trail: readonly ReferenceStep[];

    constructor(id: string, kind: ReferableKind, hostIcon: ComponentType<ReferenceIconProps> | null, trail: readonly ReferenceStep[]) {
        super();
        this.id = id;
        this.kind = kind;
        this.hostIcon = hostIcon;
        this.trail = trail;
    }

    override eq(other: ReferenceIcon): boolean {
        return (
            other.id === this.id && other.kind === this.kind && other.hostIcon === this.hostIcon && JSON.stringify(other.trail) === JSON.stringify(this.trail)
        );
    }

    toDOM(): HTMLElement {
        const holder = document.createElement('span');
        const root = createRoot(holder);
        const glyph = referenceGlyph(this.hostIcon, { id: this.id, kind: this.kind, size: 12 });

        holder.className = this.trail.length > 0 ? 'inline' : TOKEN_ICON_IN_EDITOR;
        root.render(
            this.trail.length > 0
                ? createElement(
                      Fragment,
                      null,
                      createElement(ReferenceTrail, { trail: this.trail, hostIcon: this.hostIcon, size: 12, iconClassName: TOKEN_ICON_IN_EDITOR }),
                      createElement('span', { className: TOKEN_ICON_IN_EDITOR }, glyph)
                  )
                : glyph
        );
        roots.set(holder, root);

        return holder;
    }

    override destroy(dom: HTMLElement): void {
        const root = roots.get(dom);
        roots.delete(dom);
        // The editor drops a widget inside React's own commit, where a root may not unmount at once.
        queueMicrotask(() => root?.unmount());
    }
}

/*
 * A model or an account in place of its whole token: the CLI's mark in the color of the account it runs
 * on, and the name the machine knows it by. The token is one atom, so the caret steps over it whole.
 */
class NamedChipWidget extends WidgetType {
    readonly cli: AgentKind;
    readonly look: NamedChipLook;

    constructor(cli: AgentKind, look: NamedChipLook) {
        super();
        this.cli = cli;
        this.look = look;
    }

    override eq(other: NamedChipWidget): boolean {
        return (
            other.cli === this.cli && other.look.label === this.look.label && other.look.color === this.look.color && other.look.account === this.look.account
        );
    }

    toDOM(): HTMLElement {
        const chip = document.createElement('span');
        const mark = document.createElement('span');
        const root = createRoot(mark);

        chip.className = `${REFERENCE_TONE} ${CHIP_IN_EDITOR}`;
        mark.className = TOKEN_ICON_IN_EDITOR;

        if (this.look.color !== undefined) {
            mark.style.color = this.look.color;
        }

        root.render(createElement(CliMark, { kind: this.cli, size: 12 }));
        roots.set(chip, root);
        chip.append(mark);

        if (this.look.account !== undefined) {
            const account = document.createElement('span');

            account.className = 'text-text-muted';
            account.textContent = `${this.look.account} / `;
            chip.append(account);
        }

        chip.append(this.look.label);

        return chip;
    }

    override destroy(dom: HTMLElement): void {
        const root = roots.get(dom);
        roots.delete(dom);
        queueMicrotask(() => root?.unmount());
    }
}

/* A skill of the host's own in place of its `$name`: the host's mark and the title. One atom, like a named chip. */
class HostSkillWidget extends WidgetType {
    readonly skill: HostSkill;

    constructor(skill: HostSkill) {
        super();
        this.skill = skill;
    }

    override eq(other: HostSkillWidget): boolean {
        return other.skill.name === this.skill.name && other.skill.title === this.skill.title && other.skill.icon.path === this.skill.icon.path;
    }

    toDOM(): HTMLElement {
        const chip = document.createElement('span');
        const mark = document.createElement('span');
        const root = createRoot(mark);

        chip.className = `${SKILL_TONE} ${CHIP_IN_EDITOR}`;
        mark.className = TOKEN_ICON_IN_EDITOR;
        root.render(createElement(MarkGlyph, { mark: this.skill.icon, size: 12, decorative: true }));
        roots.set(chip, root);
        chip.append(mark, this.skill.title);

        return chip;
    }

    override destroy(dom: HTMLElement): void {
        const root = roots.get(dom);
        roots.delete(dom);
        queueMicrotask(() => root?.unmount());
    }
}

/* The pill of a picture with the thumbnail of its upload, which is made once and then found again. */
function DraftImageChip({ upload, n, lit }: { upload: ChatAttachmentUpload; n: number; lit: boolean }) {
    const url = useUploadThumbnail(upload);

    return createElement(ImageChip, { n, url, name: upload.name, place: 'editor', lit });
}

/*
 * A file named in the sentence, in place of the placeholder its range covers: a picture as its
 * thumbnail and "image N", any other file as the mark of its type and "file N". One atom, so the
 * caret steps over it and a delete takes it whole. Typing never builds it anew: the same file under
 * the same number is the same widget, and another number or a change of light only draws its
 * contents again.
 */
class ImageChipWidget extends WidgetType {
    readonly key: string;
    readonly n: number;
    readonly upload: ChatAttachmentUpload;
    readonly lit: boolean;

    constructor(key: string, n: number, upload: ChatAttachmentUpload, lit: boolean) {
        super();
        this.key = key;
        this.n = n;
        this.upload = upload;
        this.lit = lit;
    }

    override eq(other: ImageChipWidget): boolean {
        return other.key === this.key && other.n === this.n && other.upload === this.upload && other.lit === this.lit;
    }

    private draw(root: Root): void {
        root.render(
            isChatImage(this.upload)
                ? createElement(DraftImageChip, { upload: this.upload, n: this.n, lit: this.lit })
                : createElement(FileChip, { n: this.n, name: this.upload.name, place: 'editor', lit: this.lit })
        );
    }

    toDOM(view: EditorView): HTMLElement {
        const holder = document.createElement('span');
        const root = createRoot(holder);

        holder.dataset.imageKey = this.key;
        // The pointer on a pill lights its file in the strip and the other pills of that file.
        holder.addEventListener('mouseenter', () => view.state.facet(choices).images?.onLit(holder.dataset.imageKey ?? null));
        holder.addEventListener('mouseleave', () => view.state.facet(choices).images?.onLit(null));
        this.draw(root);
        roots.set(holder, root);

        return holder;
    }

    override updateDOM(dom: HTMLElement): boolean {
        const root = roots.get(dom);

        if (root === undefined) {
            return false;
        }

        dom.dataset.imageKey = this.key;
        this.draw(root);

        return true;
    }

    override destroy(dom: HTMLElement): void {
        const root = roots.get(dom);
        roots.delete(dom);
        queueMicrotask(() => root?.unmount());
    }
}

/*
 * A file named in code or a quote, where the label stays text once the message is sent. It reads
 * here as it will there, under the number it has now, and is still one atom that keeps its file.
 */
class ImageLabelWidget extends WidgetType {
    readonly label: string;

    constructor(label: string) {
        super();
        this.label = label;
    }

    override eq(other: ImageLabelWidget): boolean {
        return other.label === this.label;
    }

    toDOM(): HTMLElement {
        const label = document.createElement('span');
        label.textContent = this.label;

        return label;
    }
}

interface ChipMarks {
    marks: DecorationSet;
    /* The named chips, which the caret and a delete take whole. */
    atoms: DecorationSet;
}

function chipMarks(state: EditorState): ChipMarks {
    const { mentions, skills, references = [], referenceIcon = null, named = null, hostSkills = [] } = state.facet(choices);
    const tokens = new Map(references.map((token) => [token.id, token]));
    const hosted = new Map(hostSkills.map((skill) => [skill.name, skill]));
    const marks: Range<Decoration>[] = [];
    const atoms: Range<Decoration>[] = [];
    const text = state.doc.toString();
    const code = codeRanges(state);
    const lit = state.facet(choices).images?.lit ?? null;
    // No token reaches into a pill: the placeholder under it is the file's, whatever a name happens to spell.
    const taken = [...code, ...imagesOf(state).refs];

    for (const pill of pillsOf(state)) {
        const widget = pill.pill ? new ImageChipWidget(pill.key, pill.n, pill.upload, pill.key === lit) : new ImageLabelWidget(tokenOf(pill.kind, pill.n));
        const atom = Decoration.replace({ widget }).range(pill.from, pill.to);

        marks.push(atom);
        atoms.push(atom);
    }

    // `@a.ts` in backticks is code, not a mention.
    for (const range of withNamedChips(text, chipRanges(text, mentions, skills, taken, references), taken)) {
        if (range.kind === 'model' || range.kind === 'account') {
            // A named range always holds a `<cli>/`, since the pattern that found it requires one.
            const { cli, id, account } = namedChipParts(range.value)!;
            const look = named?.(range.kind, cli, id, account) ?? { label: id, color: undefined, account };
            const atom = Decoration.replace({ widget: new NamedChipWidget(cli as AgentKind, look) }).range(range.from, range.to);

            marks.push(atom);
            atoms.push(atom);

            continue;
        }

        const hostSkill = range.kind === 'skill' ? hosted.get(range.value) : undefined;

        if (hostSkill !== undefined) {
            const atom = Decoration.replace({ widget: new HostSkillWidget(hostSkill) }).range(range.from, range.to);

            marks.push(atom);
            atoms.push(atom);

            continue;
        }

        if (range.kind !== 'reference') {
            marks.push((range.kind === 'skill' ? skillMark : mentionMark).range(range.from, range.to));

            continue;
        }

        marks.push(referenceMark.range(range.from, range.to));
        const token = tokens.get(range.value);

        if (token?.kind !== undefined && token.kind !== null) {
            marks.push(
                Decoration.replace({ widget: new ReferenceIcon(range.value, token.kind, referenceIcon, token.trail ?? []) }).range(range.from, range.from + 1)
            );
        }
    }

    return { marks: Decoration.set(marks, true), atoms: Decoration.set(atoms, true) };
}

const chipField = StateField.define<ChipMarks>({
    create: chipMarks,
    // The parser finishes a long text after the edit that asked for it, and a code span it finds then unmakes a chip.
    update: (marks, tr) =>
        tr.docChanged ||
        tr.startState.facet(choices) !== tr.state.facet(choices) ||
        syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
        imagesOf(tr.startState) !== imagesOf(tr.state)
            ? chipMarks(tr.state)
            : marks,
    provide: (field) => [EditorView.decorations.from(field, (value) => value.marks), EditorView.atomicRanges.of((view) => view.state.field(field).atoms)]
});

/* Draws the chosen `@path`, `$name` and `#name` tokens and the named files as chips; a new `ChipChoices` object is what redraws them. */
export function chipDecorations(value: ChipChoices): Extension {
    return [choices.of(value), chipField];
}
