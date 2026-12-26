import { onBeforeUnmount, onMounted, type ShallowRef } from 'vue';

/** Draws the demo `src` in `host` from mount to unmount of the calling component. */
export function useMountedDemo(host: Readonly<ShallowRef<HTMLElement | null>>, src: string): void {
    let unmount: (() => void) | null = null;
    let gone = false;

    onMounted(async () => {
        // Only in the browser: React and the demo load once the page is there, never during the static render.
        const { mountDemo } = await import('./mount.tsx');
        const element = host.value;

        if (gone || element === null) {
            return;
        }

        unmount = await mountDemo(src, element);

        if (gone) {
            unmount();
        }
    });

    onBeforeUnmount(() => {
        gone = true;
        unmount?.();
    });
}
