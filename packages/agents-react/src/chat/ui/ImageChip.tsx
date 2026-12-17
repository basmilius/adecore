import { fileToken, imageToken } from '@adecore/agent-contracts';
import { FileIcon, Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Image as ImageGlyph } from 'lucide-react';
import type { HTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
    ATTACHMENT_IN_EDITOR,
    ATTACHMENT_IN_MESSAGE,
    IMAGE_CHIP_LIT,
    IMAGE_CHIP_THUMB,
    IMAGE_CHIP_THUMB_IN_EDITOR,
    IMAGE_CHIP_THUMB_IN_MESSAGE,
    REFERENCE_TONE,
    TOKEN_ICON,
    TOKEN_ICON_IN_EDITOR
} from './chips';

interface PillProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
    /* The file's name, read out after the label. */
    name: string;
    /* `editor` sits on the composer's line around the editor's own characters, `message` in the transcript. */
    place: 'editor' | 'message';
    /* Its card in the strip is hovered or focused, or another pill of the same file is. */
    lit?: boolean;
    onOpen?: () => void;
    ref?: Ref<HTMLSpanElement>;
}

interface AttachmentPillProps extends PillProps {
    kind: 'image' | 'file';
    /* The wire's label, which a selection copies. */
    token: string;
    /* The word a person reads, such as "image 2". */
    label: string;
    /* What stands before the word: a thumbnail, or the mark of the file's type. */
    mark: ReactNode;
}

/* What a pill of a picture and a pill of any other file share: the tone, the way it opens and what a copy of it reads. */
function AttachmentPill({ kind, token, label, mark, name, place, lit = false, onOpen, className, ...rest }: AttachmentPillProps) {
    const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>): void => {
        if (onOpen !== undefined && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onOpen();
        }
    };

    return (
        <span
            {...rest}
            className={clsx(
                'not-prose',
                place === 'editor' ? ATTACHMENT_IN_EDITOR : ATTACHMENT_IN_MESSAGE,
                lit ? IMAGE_CHIP_LIT : REFERENCE_TONE,
                onOpen !== undefined && 'cursor-pointer focus-visible:outline-2 focus-visible:outline-accent-on-surface',
                className
            )}
            data-chip={kind}
            data-chip-value={token}
            data-lit={lit ? '' : undefined}
            aria-label={`${label}, ${name}`}
            role={onOpen === undefined ? 'img' : 'button'}
            tabIndex={onOpen === undefined ? undefined : 0}
            onClick={onOpen}
            onKeyDown={onOpen === undefined ? undefined : onKeyDown}
        >
            {mark}
            <span aria-hidden className="sr-only">
                {token}
            </span>
            <span aria-hidden className="select-none">
                {label}
            </span>
        </span>
    );
}

interface ImageChipProps extends PillProps {
    /* 1-based, among the pictures of the draft or the message. */
    n: number;
    /* The picture's own small rendering; a mark stands in while it is made or when there is none. */
    url: string | null;
}

/*
 * A picture named at its place in the sentence: a small thumbnail and "image N", in the neutral tone of
 * a reference. A selection copies the wire's label, so a copy reads the same outside the app.
 */
export function ImageChip({ n, url, place, ...rest }: ImageChipProps) {
    const { t } = useTranslation('agent-chat');

    return (
        <AttachmentPill
            {...rest}
            kind="image"
            token={imageToken(n)}
            label={t('attachments.image.label', { n })}
            place={place}
            mark={
                url === null ? (
                    <span aria-hidden className={place === 'editor' ? TOKEN_ICON_IN_EDITOR : TOKEN_ICON}>
                        <Icon icon={ImageGlyph} size={place === 'editor' ? 12 : 14} />
                    </span>
                ) : (
                    <img
                        aria-hidden
                        alt=""
                        src={url}
                        draggable={false}
                        className={clsx(
                            IMAGE_CHIP_THUMB,
                            place === 'editor' ? [IMAGE_CHIP_THUMB_IN_EDITOR, TOKEN_ICON_IN_EDITOR] : [IMAGE_CHIP_THUMB_IN_MESSAGE, TOKEN_ICON]
                        )}
                    />
                )
            }
        />
    );
}

interface FileChipProps extends PillProps {
    /* 1-based, among the files of the draft or the message that are no picture. */
    n: number;
}

/*
 * Any other file named at its place in the sentence: the mark of its type and "file N". The name
 * decides the mark, and a type the icon set does not know gets its plain file.
 */
export function FileChip({ n, place, name, ...rest }: FileChipProps) {
    const { t } = useTranslation('agent-chat');

    return (
        <AttachmentPill
            {...rest}
            kind="file"
            token={fileToken(n)}
            label={t('attachments.file.label', { n })}
            name={name}
            place={place}
            mark={
                place === 'editor' ? (
                    <span aria-hidden className={TOKEN_ICON_IN_EDITOR}>
                        <FileIcon path={name} size={12} />
                    </span>
                ) : (
                    <FileIcon path={name} size={14} className={TOKEN_ICON} />
                )
            }
        />
    );
}
