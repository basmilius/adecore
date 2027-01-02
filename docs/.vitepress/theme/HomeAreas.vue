<template>
    <div class="home-areas">
        <section
            v-for="area of PACKAGE_AREAS"
            :key="area.title"
            class="home-area">
            <h2>{{ area.title }}</h2>
            <p>{{ area.summary }}</p>
            <ul>
                <li
                    v-for="item of area.packages"
                    :key="item.folder">
                    <a :href="`/${item.folder}/`">
                        <span class="name">{{ item.label }}</span>
                        <span class="blurb">{{ item.blurb }}</span>
                    </a>
                </li>
            </ul>
        </section>
    </div>
</template>

<script
    lang="ts"
    setup>
    import { PACKAGE_AREAS } from '../packages.ts';
</script>

<style scoped>
    .home-areas {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
        gap: 16px;
    }

    .home-area {
        padding: 24px;
        border: 1px solid var(--vp-c-divider);
        border-radius: 12px;
        background: var(--vp-c-bg-soft);
    }

    .home-area h2 {
        margin: 0;
        padding: 0;
        border: 0;
        font-size: 20px;
        line-height: 28px;
    }

    .home-area p {
        margin: 8px 0 16px;
        color: var(--vp-c-text-2);
        font-size: 14px;
        line-height: 22px;
    }

    .home-area ul {
        margin: 0;
        padding: 0;
        list-style: none;
    }

    .home-area li {
        margin: 0;
    }

    .home-area a {
        display: flex;
        flex-direction: column;
        margin: 0 -10px;
        padding: 6px 10px;
        border-radius: 8px;
        text-decoration: none;
        transition: background-color 0.15s;
    }

    .home-area a:hover {
        background: var(--vp-c-default-soft);
    }

    .name {
        color: var(--vp-c-brand-1);
        font-size: 14px;
        font-weight: 600;
        line-height: 20px;
    }

    .blurb {
        color: var(--vp-c-text-2);
        font-size: 13px;
        line-height: 20px;
    }
</style>
