<script setup lang="ts">
import CsResponsiveOverlayDialogDrawer from '@/components/common/responsive-overlay/DialogDrawer.vue'
import Button from '@/components/ui/button/Button.vue'

/** 关系管理外壳参数。 */
const props = withDefaults(defineProps<{
    /** 是否以内嵌页面形式渲染。 */
    page?: boolean
    /** 页面或弹窗标题。 */
    title: string
    /** 页面模式顶部描述文案。 */
    pageEyebrow?: string
    /** 页面或弹窗描述。 */
    description?: string
    /** 关闭按钮文案。 */
    closeLabel: string
}>(), { page: false, pageEyebrow: undefined, description: undefined })
/** 弹窗退场完成后交由动态宿主释放。 */
const emit = defineEmits<{ afterClose: [] }>()
/** 弹窗开关。页面模式下由父组件控制渲染，不使用该状态。 */
const open = defineModel<boolean>('open', { default: false })
/** 管理导航文案。 */
const { t } = useI18n()
/** 移动端管理页直接提供服务设置入口。 */
const { openSettings } = useBridgeSettings()
</script>

<template>
    <CsBridgeDetailPanel
        v-if="props.page"
        class="h-full"
    >
        <CsWorkspaceContent
            as="header"
            class="shrink-0 pt-3 sm:pt-8 sm:pb-1"
        >
            <h1 class="sr-only">
                {{ pageEyebrow || title }}
            </h1>
            <div class="mb-4 flex items-center justify-between gap-2">
                <CsWorkspacePageNav
                    back-path="/bridge"
                    :back-label="t('bridge.sessionsNav')"
                    icon="askx-objects:project-management"
                    :label="pageEyebrow || title"
                    class="mb-0! min-w-0 flex-1"
                />
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    class="shrink-0 lg:hidden"
                    :aria-label="t('bridge.serviceSettings')"
                    @click="openSettings()"
                >
                    <Icon
                        name="askx-actions:settings"
                        class="size-5"
                    />
                </Button>
            </div>
        </CsWorkspaceContent>
        <slot />
        <footer
            v-if="$slots.footer"
            class="shrink-0 border-t px-6 py-4"
        >
            <slot name="footer" />
        </footer>
    </CsBridgeDetailPanel>
    <CsResponsiveOverlayDialogDrawer
        v-else
        v-model:open="open"
        :title="title"
        :description="description"
        :dialog="{ content: { class: 'h-[min(40rem,90dvh)] sm:max-w-2xl' } }"
        :drawer="{ content: { class: 'h-[90dvh]' } }"
        shell-class="h-full min-h-0"
        header-class="pb-2 md:pb-2"
        body-class="min-h-0 flex flex-1 flex-col px-5 pb-5 pt-2 sm:px-6"
        footer-class="shrink-0 border-t p-4"
        :close-label="closeLabel"
        @after-close="emit('afterClose')"
    >
        <div
            v-if="description"
            class="mb-5 flex shrink-0 items-start gap-3 rounded-xl bg-muted/50 px-4 py-3"
        >
            <Icon
                name="askx-objects:users"
                class="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <p class="min-w-0 truncate text-sm font-medium">
                {{ description }}
            </p>
        </div>
        <slot />
        <template
            v-if="$slots.footer"
            #footer
        >
            <slot name="footer" />
        </template>
    </CsResponsiveOverlayDialogDrawer>
</template>
