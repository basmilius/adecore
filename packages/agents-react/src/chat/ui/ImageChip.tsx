import { imageToken } from '@adecore/agent-contracts';
import { Icon } from '@adecore/ui';
import clsx from 'clsx';
import { Image as ImageGlyph } from 'lucide-react';
import type { HTMLAttributes, KeyboardEvent, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
    CHIP_IN_EDITOR,
    IMAGE_CHIP_LIT,
    IMAGE_CHIP_THUMB,
    IMAGE_CHIP_THUMB_IN_EDITOR,
    IMAGE_CHIP_THUMB_IN_MESSAGE,
    REFERENCE_TONE,
    TOKEN_ICON,
    TOKEN_ICON_IN_EDITOR,
    TOKEN_IN_MESSAGE
} from './chips';

interface ImageChipProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
    /* 1-based, among the pictures of the draft or the message. */
    n: number;
    /* The picture's own small rendering; a mark stands in while it is made or when there is none. */
    url: string | null;
    /* The file's name, read out after the label. */
    name: string;
    /* `editor` sits on the composer's line around the editor's own characters, `message` in the transcript. */
    place: 'editor' | 'message';
    /* Its thumbnail in the strip is hovered or focused, or another pill of the same picture is. */
    lit?: boolean;
    onOpen?: () => void;
    ref?: Ref<HTMLSpanElement>;
}

/*
 * A picture named at its place in the sentence: a small thumbnail and "image N", in the neutral tone of
 * a reference. A selection copies the wire's label, so a copy reads the same outside the app.
 */
export function ImageChip({ n, url, name, place, lit = false, onOpen, className, ...rest }: ImageChipProps) {
    const { t } = useTranslation('agent-chat');
    const label = t('attachments.image.label', { n });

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
                place === 'editor' ? CHIP_IN_EDITOR : TOKEN_IN_MESSAGE,
                lit ? IMAGE_CHIP_LIT : REFERENCE_TONE,
                onOpen !== undefined && 'cursor-pointer focus-visible:outline-2 focus-visible:outline-accent-on-surface',
                className
            )}
            data-chip="image"
            data-chip-value={imageToken(n)}
            data-lit={lit ? '' : undefined}
            aria-label={`${label}, ${name}`}
            role={onOpen === undefined ? 'img' : 'button'}
            tabIndex={onOpen === undefined ? undefined : 0}
            onClick={onOpen}
            onKeyDown={onOpen === undefined ? undefined : onKeyDown}
        >
            {url === null ? (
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
            )}
            <span aria-hidden className="sr-only">
                {imageToken(n)}
            </span>
            <span aria-hidden className="select-none">
                {label}
            </span>
        </span>
    );
}
