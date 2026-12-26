<template>
    <div class="demo">
        <div
            class="demo-stage vp-raw"
            :class="{ 'demo-stage-fill': fill }">
            <div
                ref="host"
                class="demo-host"/>
        </div>
        <div class="demo-code">
            <slot/>
        </div>
    </div>
</template>

<script
    lang="ts"
    setup>
    import { useTemplateRef } from 'vue';
    import { useMountedDemo } from './mounted-demo.ts';

    const {fill = false, src} = defineProps<{
        readonly src: string;
        /* The demo takes the whole stage instead of standing in its middle, for a layout that fills a frame. */
        readonly fill?: boolean;
    }>();

    const host = useTemplateRef<HTMLDivElement>('host');

    useMountedDemo(host, src);
</script>
