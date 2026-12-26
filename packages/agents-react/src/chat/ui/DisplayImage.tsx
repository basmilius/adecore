import { useEffect, useState, type ComponentProps } from 'react';
import { imageDocumentForDisplay, imageForDisplay } from '../image-display';

type ImageProps = ComponentProps<'img'>;

/** An image with a HEIC/HEIF fallback for browsers without a native decoder. Remote sources must allow cross-origin reads. */
export function DisplayImage({ src, onError, ...props }: ImageProps) {
    return <ImageSource key={typeof src === 'string' ? src : undefined} {...props} src={src} onError={onError} />;
}

async function decodeImageForDisplay(src: string, isCanceled: () => boolean): Promise<{ url: string; revoke: boolean } | null> {
    try {
        const embedded = await imageDocumentForDisplay(src);

        if (isCanceled()) {
            return null;
        }

        if (embedded !== src) {
            return { url: embedded, revoke: false };
        }

        const response = await fetch(src, { referrerPolicy: 'no-referrer' });

        if (!response.ok || isCanceled()) {
            return null;
        }

        const blob = await response.blob();
        const image = await imageForDisplay(blob);

        if (isCanceled() || image === blob) {
            return null;
        }

        return { url: URL.createObjectURL(image), revoke: true };
    } catch {
        // The failed image keeps the browser's alt text when it cannot be read or decoded.
        return null;
    }
}

function ImageSource({ src, onError, ...props }: ImageProps) {
    const [failed, setFailed] = useState(false);
    const [decodedUrl, setDecodedUrl] = useState<string | null>(null);

    useEffect(() => {
        if (typeof src !== 'string' || !failed) {
            return;
        }

        let canceled = false;
        let url: string | null = null;

        void decodeImageForDisplay(src, () => canceled).then((result) => {
            if (result === null) {
                return;
            }

            if (canceled) {
                if (result.revoke) {
                    URL.revokeObjectURL(result.url);
                }

                return;
            }

            if (result.revoke) {
                url = result.url;
            }

            setDecodedUrl(result.url);
        });

        return () => {
            canceled = true;

            if (url !== null) {
                URL.revokeObjectURL(url);
            }
        };
    }, [src, failed]);

    return (
        <img
            src={decodedUrl ?? src}
            {...props}
            onError={(event) => {
                setFailed(true);
                onError?.(event);
            }}
        />
    );
}
