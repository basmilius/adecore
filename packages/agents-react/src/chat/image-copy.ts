import { imageForDisplay } from './image-display';

const PNG = 'image/png';

// A vector picture has no pixels of its own, so it is drawn sharp enough for a high-density screen.
const VECTOR_SCALE = 2;

function isVector(type: string): boolean {
    return type.startsWith('image/svg+xml');
}

async function drawnAsPng(url: string, scale: number): Promise<Blob> {
    const image = new Image();
    image.src = url;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext('2d');

    if (context === null || canvas.width === 0 || canvas.height === 0) {
        throw new Error('This image has nothing to draw');
    }

    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob === null ? reject(new Error('This image cannot be drawn')) : resolve(blob)), PNG);
    });
}

async function fetched(url: string): Promise<Blob> {
    // The cached answer may be the one an `<img>` got, without the headers a cross-origin read needs.
    const response = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer' });

    if (!response.ok) {
        throw new Error(`The image answered ${response.status}`);
    }

    return response.blob();
}

async function pngOf(source: string | Blob): Promise<Blob> {
    // A page's policy may refuse to fetch a data URL, and an image element reads it without.
    if (typeof source === 'string' && source.startsWith('data:')) {
        return drawnAsPng(source, isVector(source.slice('data:'.length)) ? VECTOR_SCALE : 1);
    }

    const image = await imageForDisplay(typeof source === 'string' ? await fetched(source) : source);

    if (image.type === PNG) {
        return image;
    }

    const url = URL.createObjectURL(image);

    try {
        return await drawnAsPng(url, isVector(image.type) ? VECTOR_SCALE : 1);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Copies an image as PNG, the one picture format every browser writes. Takes a URL or the bytes, and a remote URL must
 * allow cross-origin reads. Never rejects.
 */
export async function copyImage(source: string | Blob): Promise<boolean> {
    const png = pngOf(source);

    try {
        // The clipboard takes the promise, so the press that asked still counts once the bytes are here.
        await navigator.clipboard.write([new ClipboardItem({ [PNG]: png })]);

        return true;
    } catch {
        png.catch(() => undefined);

        return false;
    }
}
