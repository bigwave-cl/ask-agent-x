<script setup lang="ts">
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Button from '@/components/ui/button/Button.vue'
import AgentMessageAnchorRail from './AgentMessageAnchorRail.vue'
import AgentMessageCard from './AgentMessageCard.vue'
import AgentMessageListSkeleton from './AgentMessageListSkeleton.vue'
import { extractMessageAnchors, getMessageAnchorId } from './messageAnchors'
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
const { scroll, contentRef, viewportElement, pinned, resolveLayout, more, latest, unpin, enteringKeys } = useMessageListRendering(agent)
/** 翻译入口。 */
const { t } = useI18n()
/** 左侧消息锚点栏数据，随当前消息集合动态生成。 */
const messageAnchors = computed(() => extractMessageAnchors(messages.value, t('bridge.conversation.imageMessage')))
/** 需要绑定锚点 DOM 标识的消息集合。 */
const anchorMessageIds = computed(() => new Set(messageAnchors.value.map(anchor => anchor.messageId)))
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
</script>

<template>
    <div class="@container relative flex min-h-0 flex-1 flex-col [contain:layout_paint]">
        <ScrollArea
            ref="scroll"
            class="min-h-0 flex-1"
            viewport-class="px-3 py-3.5 sm:px-6 sm:py-6"
        >
            <div
                ref="contentRef"
                class="mx-auto flex w-full min-w-0 max-w-3xl flex-col"
            >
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
                    v-for="(item, index) in messages"
                    :key="item.clientMessageId || item.id"
                >
                    <AgentMessageCard
                        :item="item"
                        :anchor-id="anchorMessageIds.has(item.clientMessageId || item.id) ? getMessageAnchorId(item) : undefined"
                        :virtualize-offscreen="index < messages.length - 6"
                        :entering="enteringKeys.has(item.clientMessageId || item.id)"
                        :show-turn-status="turns.get(keyFor(item))?.reasoningItems[0] === item.id"
                        :turn-duration="turns.get(keyFor(item))?.reasoningItems[0] === item.id ? duration(item) : null"
                        :reasoning-panels="turns.get(keyFor(item))?.reasoningItems[0] === item.id ? turns.get(keyFor(item))?.reasoningItems : undefined"
                        :in-reasoning-group="turns.get(keyFor(item))?.reasoningItemSet.has(item.id) ?? false"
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
        <AgentMessageAnchorRail
            :anchors="messageAnchors"
            :viewport="viewportElement"
            :thread-id="agent.threadId.value"
            @navigate="unpin"
        />
        <div class="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
            <Transition name="bridge-latest-btn">
                <Button
                    v-if="!pinned && messages.length"
                    class="pointer-events-auto bridge-mint-squishy border-bridge-border bg-bridge-surface/95 text-bridge-ink shadow-md hover:border-bridge-accent/50 hover:bg-bridge-accent-soft hover:text-bridge-accent"
                    variant="outlined"
                    size="icon-lg"
                    shape="pill"
                    :aria-label="t('bridge.conversation.latest')"
                    :title="t('bridge.conversation.latest')"
                    @click="latest"
                >
                    <Icon
                        name="askx-navigation:double-chevron-down"
                        class="size-[18px]"
                        aria-hidden="true"
                    />
                </Button>
            </Transition>
        </div>
    </div>
</template>

<style scoped>
.bridge-latest-btn-enter-active {
    transition: opacity 200ms cubic-bezier(0.22, 1, 0.36, 1), transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.bridge-latest-btn-leave-active {
    transition: opacity 160ms cubic-bezier(0.22, 1, 0.36, 1), transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.bridge-latest-btn-enter-from,
.bridge-latest-btn-leave-to {
    opacity: 0;
    transform: translateY(10px) scale(0.92);
}

@media (prefers-reduced-motion: reduce) {
    .bridge-latest-btn-enter-active,
    .bridge-latest-btn-leave-active {
        transition: opacity 120ms linear;
    }

    .bridge-latest-btn-enter-from,
    .bridge-latest-btn-leave-to {
        transform: none;
    }
}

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
