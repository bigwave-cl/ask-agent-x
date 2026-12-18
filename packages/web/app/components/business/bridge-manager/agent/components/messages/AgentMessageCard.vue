<script setup lang="ts">
import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import type { MessageRenderCompletePayload } from '../../core/types'
import AgentMessageCommonCard from './AgentMessageCommonCard.vue'
import AgentMessageToolbar from './AgentMessageToolbar.vue'
import AgentTurnStatus from './AgentTurnStatus.vue'
import { resolveMessageCard } from './messageCardRegistry'
import { isTurnProcess, isTurnProcessText } from './useMessageTurnDetails'
/** 当前标准消息。 */
const props = withDefaults(defineProps<{
    /** 要渲染的标准消息。 */
    item: BridgeConversationItem
    /** 仅尾部新增消息首次挂载时播放入场。 */
    entering?: boolean
    /** 当前消息承载轮次状态行。 */
    showTurnStatus: boolean
    /** 已记录的轮次总耗时。 */
    turnDuration: number | null
    /** 同轮所有的公开思考面板标识（仅状态行卡片使用）。 */
    reasoningPanels?: string[]
    /** 当前过程项是否属于本轮公开思考集合。 */
    inReasoningGroup: boolean
    /** 公开思考当前是否展开。 */
    reasoningOpen: boolean
    /** 供左侧消息锚点跳转定位的 DOM 标识。 */
    anchorId?: string
    /** 离屏列表项是否启用 content-visibility；尾部近期消息禁用以保证首屏锁底高度精确。 */
    virtualizeOffscreen?: boolean
}>(), {
    virtualizeOffscreen: true,
})
/** 统一上报消息布局变化。 */
const emit = defineEmits<{ 'render-complete': [payload: MessageRenderCompletePayload], 'toggle-reasoning': [] }>()
/** 公开思考和阶段消息使用同一轮的折叠面板。 */
const belongsToProcess = computed(() => isTurnProcess(props.item))
/** 工具卡保留原有展示，文字过程沿用正文卡片。 */
const card = computed(() => isTurnProcessText(props.item) ? null : resolveMessageCard(props.item))
/** 展开状态同时驱动视觉高度和键盘访问。 */
const processOpen = computed(() => props.reasoningOpen && props.inReasoningGroup)
/** 收起过渡结束前保留内部节点，避免高度收起动画时内容骤然消失。 */
const processClosing = ref(false)
/** 收起延迟清理定时器。 */
let processClosingTimer: ReturnType<typeof setTimeout> | undefined
/** 释放折叠过渡中的延迟卸载状态。 */
function finishProcessClosing(): void {
    clearTimeout(processClosingTimer)
    processClosingTimer = undefined
    processClosing.value = false
}
watch(processOpen, (open, wasOpen) => {
    if (open) {
        finishProcessClosing()
        return
    }
    if (wasOpen && typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        finishProcessClosing()
        processClosing.value = true
        processClosingTimer = setTimeout(() => {
            finishProcessClosing()
            emit('render-complete', { messageId: props.item.id })
        }, 240)
        return
    }
    finishProcessClosing()
})
onBeforeUnmount(finishProcessClosing)
/** 过程区收起或展开过渡结束后释放节点并重测布局。 */
function handleProcessTransitionEnd(event: TransitionEvent): void {
    if (event.propertyName === 'grid-template-rows') {
        finishProcessClosing()
        emit('render-complete', { messageId: props.item.id })
    }
}
/** 只为用户和 Agent 正文提供消息操作。 */
const hasToolbar = computed(() => !belongsToProcess.value && props.item.kind === 'message' && (props.item.role === 'user' || props.item.role === 'assistant'))
/** 轮次状态行控制的 DOM 标识。 */
function panelId(itemId: string): string { return `bridge-reasoning-${encodeURIComponent(itemId)}` }
/** 翻译入口。 */
const { t } = useI18n()
</script>

<template>
    <article
        :id="anchorId"
        class="group/message flex min-w-0 scroll-mt-5 flex-col"
        :class="{
            'bridge-message-enter': entering,
            'bridge-message-cv': virtualizeOffscreen && (!belongsToProcess || processOpen || processClosing),
            'pt-5 first:pt-0': showTurnStatus || !belongsToProcess,
        }"
        :aria-label="item.role === 'user' ? t('bridge.conversation.userMessage') : t('bridge.conversation.agentMessage')"
        :aria-hidden="belongsToProcess && !showTurnStatus && !processOpen ? true : undefined"
    >
        <AgentTurnStatus
            v-if="showTurnStatus"
            :class="{ 'order-last mt-2': item.role === 'user' }"
            :duration="turnDuration"
            :open="reasoningOpen"
            :panels="(reasoningPanels ?? []).map(panelId)"
            @toggle="emit('toggle-reasoning')"
        />
        <div
            v-if="belongsToProcess"
            :id="panelId(item.id)"
            class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
            :class="processOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
            :inert="!processOpen"
            @transitionend.self="handleProcessTransitionEnd"
        >
            <div class="min-h-0 overflow-hidden">
                <template v-if="processOpen || processClosing">
                    <component
                        :is="card"
                        v-if="card"
                        :class="showTurnStatus ? 'mt-2' : 'mt-5'"
                        :item="item"
                        :process-visible="processOpen"
                        @render-complete="emit('render-complete', $event)"
                    />
                    <AgentMessageCommonCard
                        v-else-if="item.content"
                        :class="showTurnStatus ? 'mt-2' : 'mt-5'"
                        :item="item"
                        process
                        @render-complete="emit('render-complete', $event)"
                    />
                </template>
            </div>
        </div>
        <AgentMessageCommonCard
            v-else
            :item="item"
            @render-complete="emit('render-complete', $event)"
        />
        <component
            :is="card"
            v-if="card && !belongsToProcess"
            :item="item"
            @render-complete="emit('render-complete', $event)"
        />
        <AgentMessageToolbar
            v-if="hasToolbar"
            :item="item"
        />
    </article>
</template>

<style scoped>
.bridge-message-cv {
    content-visibility: auto;
    contain-intrinsic-size: auto 96px;
    contain: layout style;
}

.bridge-message-enter {
    animation: bridge-message-enter 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes bridge-message-enter {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
    .bridge-message-enter { animation: none; }
}
</style>
