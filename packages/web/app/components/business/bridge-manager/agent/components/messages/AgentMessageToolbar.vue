<script setup lang="ts">
import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import Button from '@/components/ui/button/Button.vue'
import { useCopyText } from '@/composables/useCopyText'
import { readMessageTime } from './useMessageTurnDetails'

/** 模块级缓存日期格式化器，避免每条消息重复构造 Intl.DateTimeFormat。 */
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>()

/**
 * 按语言与跨日状态复用 Intl.DateTimeFormat 格式化消息时间。
 *
 * @param localeValue 当前界面语言。
 * @param date 待格式化日期。
 * @param sameDay 是否与当前为同一日历天。
 * @param sameYear 是否与当前为同一年。
 * @returns 格式化后的本地时间字符串。
 */
function formatToolbarTime(localeValue: string, date: Date, sameDay: boolean, sameYear: boolean): string {
    const mode = sameDay ? 'day' : sameYear ? 'year' : 'full'
    const cacheKey = `${localeValue}:${mode}`
    let formatter = dateFormatterCache.get(cacheKey)
    if (!formatter) {
        const options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
        if (!sameDay) {
            options.month = 'short'
            options.day = 'numeric'
            if (!sameYear) options.year = 'numeric'
        }
        formatter = new Intl.DateTimeFormat(localeValue, options)
        dateFormatterCache.set(cacheKey, formatter)
    }
    return formatter.format(date)
}

/** 正文消息及其记录时间。 */
const props = defineProps<{ /** 当前消息。 */ item: BridgeConversationItem }>()
/** 工具栏文案与本地时间格式。 */
const { t, locale } = useI18n()
/** 复制结果使用工作台统一反馈。 */
const toast = useToast()
/** 当前工具栏位于用户消息下方。 */
const isUser = computed(() => props.item.role === 'user')
/** 用户使用发送时间，Agent 使用消息或最终轮次的完成时间。 */
const timestamp = computed(() => {
    const item = props.item
    if (isUser.value) return readMessageTime(item.source?.createdAt) ?? readMessageTime(item.createdAt)
    return readMessageTime(item.completedAt) ?? (item.phase === 'final_answer' && item.status === 'completed' ? readMessageTime(item.turnCompletedAt) : null)
})
/** 刷新工具栏的本地日历日期，避免页面跨午夜后沿用旧格式。 */
const referenceDay = ref(new Date())
/** 悬停或聚焦时重新确定今天与今年的范围。 */
function refreshReferenceDay(): void { referenceDay.value = new Date() }
/** 按当前语言和本地日历展示服务端实际记录的时间。 */
const formattedTime = computed(() => {
    if (timestamp.value === null) return ''
    const date = new Date(timestamp.value)
    const today = referenceDay.value
    const sameYear = date.getFullYear() === today.getFullYear()
    const sameDay = sameYear && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
    return formatToolbarTime(locale.value, date, sameDay, sameYear)
})
/** 使用工作台现有的复制能力。 */
async function copyMessage(event: MouseEvent): Promise<void> {
    const target = event.currentTarget instanceof Element ? event.currentTarget : undefined
    if (await useCopyText({ text: props.item.content, el: target })) toast.success(t('bridge.conversation.messageCopied'))
    else toast.error(t('bridge.conversation.messageCopyFailed'))
}
</script>

<template>
    <div
        v-if="item.content || formattedTime"
        class="group/toolbar mt-1 flex min-h-6 w-full"
        :class="isUser ? 'justify-end' : 'justify-start'"
        @mouseenter="refreshReferenceDay"
        @focusin="refreshReferenceDay"
    >
        <div
            class="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-xs text-muted-foreground opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:opacity-100"
            :tabindex="formattedTime && !item.content ? 0 : undefined"
        >
            <time
                v-if="formattedTime && timestamp !== null"
                class="tabular-nums opacity-0 transition-opacity group-hover/toolbar:opacity-100 group-focus-within/toolbar:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100"
                :class="{ 'order-last': !isUser }"
                :datetime="new Date(timestamp).toISOString()"
            >{{ formattedTime }}</time>
            <Button
                v-if="item.content"
                variant="ghost"
                size="icon-xs"
                type="button"
                class="size-8 sm:size-6"
                :title="t('bridge.conversation.copyMessage')"
                :aria-label="t('bridge.conversation.copyMessage')"
                @click="copyMessage"
            >
                <Icon
                    name="askx-actions:copy"
                    class="size-3.5"
                />
            </Button>
        </div>
    </div>
</template>
