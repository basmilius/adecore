import { useEffect, useState, type ComponentProps } from 'react';
import { imageDocumentForDisplay, imageForDisplay } from '../image-display';

type ImageProps = ComponentProps<'img'>;

/** An image with a HEIC/HEIF fallback for browsers without a native decoder. Remote sources must allow cross-origin reads. */
export function DisplayImage({ src, onError, ...props }: ImageProps) {
    return <ImageSource key={typeof src === 'string' ? src : undefined} {...props} src={src} onError={onError} />;
}

async function decodeImageForDisplay(src: string, isCancelled: () => boolean): Promise<{ url: string; revoke: boolean } | null> {
    try {
        const embedded = await imageDocumentForDisplay(src);

        if (isCancelled()) {
            return null;
        }

        if (embedded !== src) {
            return { url: embedded, revoke: false };
        }

        const response = await fetch(src, { referrerPolicy: 'no-referrer' });

        if (!response.ok || isCancelled()) {
            return null;
        }

        const blob = await response.blob();
        const image = await imageForDisplay(blob);

        if (isCancelled() || image === blob) {
            return null;
        }

        return { url: URL.createObjectURL(image), revoke: true };
    } catch {
        // The failed image keeps the browser's alt text when it cannot be read or decoded.
        return null;
    }
}

function ImageSource({ src, onError, ...props }: ImageProps) {
    const [retry, setRetry] = useState<string | null>(null);
    const [decoded, setDecoded] = useState<{ source: string; url: string } | null>(null);
    const converted = decoded !== null && decoded.source === src ? decoded.url : null;

    useEffect(() => {
        if (typeof src !== 'string' || retry !== src) {
            return;
        }

        let cancelled = false;
        let url: string | null = null;

        void decodeImageForDisplay(src, () => cancelled).then((result) => {
            if (result === null) {
                return;
            }

            if (cancelled) {
                if (result.revoke) {
                    URL.revokeObjectURL(result.url);
                }

                return;
            }

            if (result.revoke) {
                url = result.url;
            }

            setDecoded({ source: src, url: result.url });
        });

        return () => {
            cancelled = true;

            if (url !== null) {
                URL.revokeObjectURL(url);
            }
        };
    }, [src, retry]);

    return (
        <img
            src={converted ?? src}
            {...props}
            onError={(event) => {
                if (typeof src === 'string' && retry !== src) {
                    setRetry(src);
                }

                onError?.(event);
            }}
        />
    );
}
