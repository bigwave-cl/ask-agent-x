<script setup lang="ts">
/** 状态行可关联同一轮的多个公开思考面板。 */
const props = defineProps<{
    /** 已验证的轮次耗时，单位为秒。 */
    duration: number | null
    /** 当前展开状态。 */
    open: boolean
    /** 由此状态行控制的面板标识。 */
    panels: string[]
}>()
/** 点击由轮次展示状态统一处理。 */
const emit = defineEmits<{ toggle: [] }>()
/** 状态与时间遵循工作台语言。 */
const { t } = useI18n()
/** 旧记录缺少计时依据时显示零秒。 */
const label = computed(() => {
    const seconds = props.duration ?? 0
    const elapsed = seconds < 60
        ? t('bridge.conversation.elapsedSeconds', { seconds })
        : t('bridge.conversation.elapsedMinutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
    return t('bridge.conversation.turnElapsed', { elapsed })
})
</script>

<template>
    <div class="min-w-0 px-1 text-xs leading-6 text-bridge-muted">
        <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-full border border-bridge-border-soft bg-bridge-surface-subtle/85 px-3 py-1 font-medium text-bridge-muted outline-none transition-colors hover:border-bridge-border hover:text-bridge-ink focus-visible:ring-2 focus-visible:ring-ring"
            :aria-expanded="open"
            :aria-controls="panels.join(' ')"
            @click="emit('toggle')"
        >
            {{ label }}
            <Icon
                name="askx-navigation:chevron-right"
                class="size-3 transition-transform motion-reduce:transition-none"
                :class="{ 'rotate-90': open }"
                aria-hidden="true"
            />
        </button>
    </div>
</template>
