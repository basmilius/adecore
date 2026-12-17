import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import clsx from 'clsx';
import { useUploadThumbnail } from '../thumbnails';
import { ATTACHMENT_LIT } from './chips';

const BOX = 'h-14 w-14 rounded-lg border border-border';

interface UploadThumbProps {
    upload: ChatAttachmentUpload;
    /* Drawn with the accent around it, for a picture whose pill in the text is under the pointer or the focus. */
    lit?: boolean;
    /* What the picture is called where its name alone does not tell it from the next, such as with its number. Its name when left out. */
    label?: string;
}

/* An image the composer holds, drawn from its thumbnail; an empty box of the same size stands in while that is made. */
export function UploadThumb({ upload, lit = false, label }: UploadThumbProps) {
    const url = useUploadThumbnail(upload);
    const edge = lit && ATTACHMENT_LIT;
    const called = label ?? upload.name;

    if (url === null) {
        return <span role="img" aria-label={called} data-lit={lit ? '' : undefined} className={clsx('block bg-surface-sunken', BOX, edge)} />;
    }

    return <img src={url} alt={called} data-lit={lit ? '' : undefined} className={clsx('object-cover', BOX, edge)} />;
}
