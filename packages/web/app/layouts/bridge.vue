<script setup lang="ts">
import TooltipProvider from '@/components/ui/tooltip/TooltipProvider.vue'

/** Bridge 子页面当前路由。 */
const route = useRoute()
/** 本地化路由构造器。 */
const localePath = useLocalePath()
/** 管理页与会话页的公共导航选中状态。 */
const management = computed(() => route.path === localePath('/bridge/management') || route.path.endsWith('/bridge/management'))
/** 布局内的服务与项目设置共用同一上下文。 */
const control = provideBridgeServiceControl()
provideBridgeProjectSettings(control)
</script>

<template>
    <TooltipProvider :delay-duration="150">
        <div
            class="grid h-svh min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground lg:grid-cols-[4rem_minmax(0,1fr)] lg:grid-rows-1 lg:gap-2 lg:p-2
                bg-linear-135 from-[color:color-mix(in_srgb,color-mix(in_srgb,var(--background)_92%,var(--foreground))_96%,var(--warning))]
                to-[color:color-mix(in_srgb,color-mix(in_srgb,var(--background)_90%,var(--foreground))_88%,var(--ds-color-special-signal-default))]
                dark:from-[color:color-mix(in_srgb,color-mix(in_srgb,var(--ds-color-bg-surface-elevated)_72%,var(--background))_98%,var(--warning))]
                dark:to-[color:color-mix(in_srgb,color-mix(in_srgb,var(--ds-color-bg-surface-elevated)_72%,var(--background))_91%,var(--ds-color-special-signal-default))]"
        >
            <CsBridgeLayoutSidebar :management="management" />
            <main class="h-full min-h-0 min-w-0">
                <slot />
            </main>
        </div>
    </TooltipProvider>
</template>
