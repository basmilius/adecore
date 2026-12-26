<template>
    <div class="home-showcase demo-stage demo-stage-fill vp-raw">
        <div
            ref="host"
            class="demo-host"/>
    </div>
</template>

<script
    lang="ts"
    setup>
    import { useTemplateRef } from 'vue';
    import { useMountedDemo } from './mounted-demo.ts';

    const host = useTemplateRef<HTMLDivElement>('host');

    useMountedDemo(host, 'home/showcase');
</script>

<style scoped>
    .home-showcase {
        min-height: 560px;
        margin: 0 0 64px;
        background: transparent;
    }
</style>
