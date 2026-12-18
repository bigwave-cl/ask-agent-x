<template>
    <section
        class="relative isolate flex min-h-0 min-w-0 flex-col overflow-hidden lg:rounded-[26px] lg:border-[1.5px] lg:border-bridge-border lg:shadow-[var(--ds-color-bridge-jelly-shadow)]"
    >
        <!-- 静态磨砂背景层独立于滚动视口，避免滚动时重算全屏 backdrop-filter -->
        <div
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-bridge-surface supports-backdrop-filter:backdrop-blur-md [@media(prefers-reduced-transparency:reduce)]:bg-card! [@media(prefers-reduced-transparency:reduce)]:backdrop-filter-none!"
        />
        <slot />
    </section>
</template>
