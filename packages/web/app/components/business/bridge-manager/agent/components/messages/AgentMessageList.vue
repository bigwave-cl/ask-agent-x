<script setup lang="ts">
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Button from '@/components/ui/button/Button.vue'
import AgentMessageCard from './AgentMessageCard.vue'
import AgentMessageListSkeleton from './AgentMessageListSkeleton.vue'
import { useMessageListRendering } from './useMessageListRendering'
import { getThinkingMessageId, useMessageTurnDetails } from './useMessageTurnDetails'
import { useProvidedAgentCore } from '../../core/useAgentCore'
/** 列表只消费当前注入的历史 owner。 */
const agent = useProvidedAgentCore()
/** 消息、加载与游标来自同一历史快照。 */
const { messages, loading, loadingMore, nextCursor, turn } = agent.historyHub
/** 仅为已选择的会话等待首屏，实时消息到来后立即显示内容。 */
const showSkeleton = computed(() => Boolean(agent.threadId.value && loading.value && !messages.value.length))
/** 分页按钮按游标展示。 */
const hasMore = computed(() => Boolean(nextCursor.value))
/** 所有滚动与渲染完成通知统一进入布局 helper。 */
const { scroll, pinned, resolveLayout, more, latest, enteringKeys } = useMessageListRendering(agent)
/** 单轮耗时与公开思考交互。 */
const { turns, keyFor, isOpen, toggle, duration } = useMessageTurnDetails(agent.threadId, messages, turn)
/** 在可见输出到来前，仅为当前发送显示正文中的等待提示。 */
const thinkingAfter = computed(() => getThinkingMessageId(messages.value, turn.value, agent.submitting.value))
watch(thinkingAfter, resolveLayout, { flush: 'post' })
/** 面板展开与收起后重新测量列表高度。 */
function toggleReasoning(item: Parameters<typeof toggle>[0]): void {
    toggle(item)
    resolveLayout()
}
/** 翻译入口。 */
const { t } = useI18n()
</script>

<template>
    <div class="relative flex min-h-0 flex-1 flex-col">
        <ScrollArea
            ref="scroll"
            class="min-h-0 flex-1"
            viewport-class="px-3 py-3.5 sm:px-6 sm:py-6"
        >
            <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col">
                <div
                    v-if="hasMore"
                    class="flex justify-center"
                >
                    <Button
                        variant="ghost"
                        :size="36"
                        :disabled="loadingMore"
                        @click="more"
                    >
                        <Icon
                            v-if="loadingMore"
                            name="askx-status:loading"
                            class="animate-spin"
                        />{{ t('bridge.conversation.earlier') }}
                    </Button>
                </div>
                <div
                    v-if="showSkeleton"
                    role="status"
                >
                    <span class="sr-only">{{ t('bridge.loading') }}</span>
                    <AgentMessageListSkeleton />
                </div>
                <template
                    v-for="item in messages"
                    :key="item.clientMessageId || item.id"
                >
                    <AgentMessageCard
                        :item="item"
                        :entering="enteringKeys.has(item.clientMessageId || item.id)"
                        :show-turn-status="turns.get(keyFor(item))?.reasoningItems[0] === item.id"
                        :turn-duration="duration(item)"
                        :reasoning-panels="turns.get(keyFor(item))?.reasoningItems ?? []"
                        :reasoning-open="isOpen(item)"
                        @toggle-reasoning="toggleReasoning(item)"
                        @render-complete="resolveLayout"
                    />
                    <div
                        v-if="thinkingAfter === item.id"
                        class="px-1 pb-1 pt-5 text-sm leading-[22px] text-muted-foreground"
                        role="status"
                    >
                        <span class="bridge-thinking-text">{{ t('bridge.conversation.thinking') }}</span>
                    </div>
                </template>
            </div>
        </ScrollArea>
        <Button
            v-if="!pinned && messages.length"
            class="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-sm"
            variant="outlined"
            :size="36"
            shape="pill"
            @click="latest"
        >
            <Icon name="askx-navigation:arrow-down" />{{ t('bridge.conversation.latest') }}
        </Button>
    </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    .bridge-thinking-text {
        color: transparent;
        background: linear-gradient(100deg, var(--muted-foreground) 30%, var(--foreground) 50%, var(--muted-foreground) 70%) 100% 0 / 220% 100%;
        background-clip: text;
        animation: bridge-thinking-text 1.8s linear infinite;
    }
}

@keyframes bridge-thinking-text {
    from { background-position: 100% 0; }
    to { background-position: -80% 0; }
}
</style>
