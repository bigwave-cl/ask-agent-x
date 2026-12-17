<script setup lang="ts">
import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import type { MessageRenderCompletePayload } from '../../core/types'
import AgentCommandText from './AgentCommandText.vue'

/** 标准过程项，不接触原始协议字段。 */
const props = withDefaults(defineProps<{
    /** 标准过程项。 */
    item: BridgeConversationItem
    /** 外层轮次展开时才允许命令高亮。 */
    processVisible?: boolean
}>(), { processVisible: true })
/** 内容尺寸改变后通知列表调整阅读位置。 */
const emit = defineEmits<{ 'render-complete': [payload: MessageRenderCompletePayload] }>()
/** 翻译入口。 */
const { t } = useI18n()
/** 标题按过程语义映射。 */
const label = computed(() => props.item.kind === 'tool' || props.item.kind === 'unknown' ? props.item.tool?.name || t('bridge.conversation.tool') : t(`bridge.conversation.${props.item.kind}`))
/** 状态与内容类型分开。 */
const statusIcon = computed(() => props.item.status === 'inProgress' ? 'askx-status:loading' : props.item.status === 'failed' ? 'askx-status:warning' : props.item.status === 'interrupted' ? 'askx-actions:stop' : 'askx-status:check')
/** 过程卡当前的展开状态。 */
const expanded = ref(false)
/** 收起动画结束前保留命令高亮，避免纯文本闪烁。 */
const closing = ref(false)
/** 保证过渡被取消或系统禁用时也能释放关闭中的内容。 */
let closingTimer: ReturnType<typeof setTimeout> | undefined
/** 展开按键控制的详情 ID。 */
const contentId = useId()
/** 输出保留原始字符与换行。 */
const commandOutput = computed(() => props.item.tool?.output || props.item.content)
/** 关闭的详情结束过渡后释放高亮。 */
function finishClosing(): void {
    clearTimeout(closingTimer)
    closing.value = false
}
/** 切换后触发高度与透明度过渡。 */
function toggle(): void {
    finishClosing()
    if (expanded.value && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        closing.value = true
        closingTimer = setTimeout(finishClosing, 240)
    }
    expanded.value = !expanded.value
    emit('render-complete', { messageId: props.item.id })
}
/** 主体高度过渡结束后补测布局，避免列表锁底时停在动画起点。 */
function handleTransitionEnd(event: TransitionEvent): void {
    if (event.propertyName === 'grid-template-rows') {
        finishClosing()
        emit('render-complete', { messageId: props.item.id })
    }
}
onBeforeUnmount(finishClosing)
</script>

<template>
    <div
        class="text-sm"
        :class="item.kind === 'command' ? 'command-card' : 'rounded-2xl border border-bridge-process-border bg-bridge-process-surface'"
        :data-command-status="item.kind === 'command' ? item.status : undefined"
    >
        <button
            type="button"
            class="process-summary flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-start text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :aria-expanded="expanded"
            :aria-controls="contentId"
            @click="toggle"
        >
            <span
                class="process-icon inline-grid shrink-0 place-items-center"
                aria-hidden="true"
            >
                <Icon
                    :name="statusIcon"
                    class="size-4"
                    :class="{ 'animate-spin motion-reduce:animate-none': item.status === 'inProgress', 'text-destructive': item.status === 'failed' }"
                />
            </span>
            <span class="min-w-0 flex-1 truncate font-medium">{{ label }}</span>
            <span class="process-status text-[11px] opacity-70">{{ t(`bridge.conversation.${item.status}`) }}</span>
            <Icon
                name="askx-navigation:chevron-down"
                class="size-3.5 transition-transform motion-reduce:transition-none"
                :class="{ 'rotate-180': expanded }"
            />
        </button>
        <div
            :id="contentId"
            class="grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none"
            :class="expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'"
            :inert="!expanded"
            @transitionend.self="handleTransitionEnd"
        >
            <div class="min-h-0 overflow-hidden">
                <div class="process-body px-3.5 pb-3.5">
                    <ol
                        v-if="item.plan?.length"
                        class="space-y-2"
                    >
                        <li
                            v-for="(step, index) in item.plan"
                            :key="index"
                            class="flex items-start gap-2.5 leading-6"
                        >
                            <Icon
                                :name="step.status === 'completed' ? 'askx-status:check' : step.status === 'inProgress' ? 'askx-status:loading' : 'askx-objects:history'"
                                class="mt-1 size-4 shrink-0 text-muted-foreground"
                                :class="{ 'animate-spin motion-reduce:animate-none': step.status === 'inProgress' }"
                            />
                            <span>{{ step.step }}</span>
                        </li>
                    </ol>
                    <div
                        v-if="item.tool?.files?.length"
                        class="space-y-1.5 font-mono text-xs"
                    >
                        <p
                            v-for="file in item.tool.files"
                            :key="file"
                            class="flex items-center gap-2 break-all"
                        >
                            <Icon
                                name="askx-objects:file-code"
                                class="shrink-0"
                            />{{ file }}
                        </p>
                    </div>
                    <div
                        v-if="item.kind === 'command'"
                        class="command-terminal min-w-0 overflow-hidden font-mono text-xs leading-5"
                    >
                        <div
                            v-if="item.tool?.command"
                            class="command-input flex items-start gap-2 px-3 py-2 [overflow-wrap:anywhere]"
                            :data-with-output="Boolean(commandOutput)"
                        >
                            <span
                                class="command-prompt shrink-0 select-none font-semibold"
                                aria-hidden="true"
                            >$</span>
                            <pre class="min-w-0 flex-1 overflow-x-auto whitespace-pre-wrap [overflow-wrap:anywhere]"><AgentCommandText
                        v-if="(expanded || closing) && processVisible"
                        :command="item.tool.command"
                            /><code v-else>{{ item.tool.command }}</code></pre>
                        </div>
                        <ScrollArea
                            v-if="commandOutput"
                            as="section"
                            :aria-label="t('bridge.conversation.commandOutput')"
                            viewport-class="max-h-56"
                        >
                            <pre
                                class="command-output px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]"
                            >{{ commandOutput }}</pre>
                        </ScrollArea>
                        <p
                            v-if="item.tool?.exitCode != null"
                            class="command-exit-code px-3 py-1.5"
                        >
                            {{ t('bridge.conversation.exitCode', { code: item.tool.exitCode }) }}
                        </p>
                    </div>
                    <BusMdcRender
                        v-else-if="item.content"
                        :value="item.content"
                        :cache-key="item.id"
                        @resolve="emit('render-complete', { messageId: item.id })"
                    />
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.command-card {
    --command-shell: oklch(0.27 0.055 257);
    --command-result: oklch(0.17 0.038 258);
    --command-text: var(--ds-color-text-white);
    --command-muted: oklch(0.78 0.025 255);
    --command-accent: oklch(0.80 0.12 244);
    --command-line: color-mix(in srgb, var(--command-text) 14%, transparent);
    --command-chip: color-mix(in srgb, var(--command-accent) 12%, transparent);
    --ds-color-text-secondary: var(--command-text);
    --ds-color-code-comment: var(--command-muted);
    --ds-color-code-keyword: var(--command-accent);
    --ds-color-code-title: var(--command-accent);
    --ds-color-code-string: oklch(0.82 0.12 150);
    --ds-color-code-number: oklch(0.86 0.1 75);
    --ds-color-code-attribute: oklch(0.82 0.09 300);
    --ds-color-code-meta: var(--command-muted);
    min-width: 0;
    border: 1px solid var(--command-line);
    border-radius: 1rem;
    background: var(--command-shell);
    color: var(--command-text);
}

.command-card .process-summary {
    border-radius: inherit;
    padding: 0.625rem 0.75rem;
    color: inherit;
}

.command-card .process-summary:hover {
    background: color-mix(in srgb, var(--command-text) 5%, transparent);
}

.command-card .process-icon {
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 0.625rem;
    outline: 1px solid var(--command-line);
    background: var(--command-chip);
    color: var(--command-accent);
}

.command-card .process-status {
    color: var(--command-muted);
    opacity: 1;
    white-space: nowrap;
}

.command-card .process-body {
    padding: 0.25rem 0.5rem 0.5rem;
}

.command-terminal {
    border-radius: 0.875rem;
    background: var(--command-result);
}

.command-input {
    background: var(--command-chip);
    color: var(--command-text);
}

.command-input[data-with-output='true'] {
    border-block-end: 1px solid var(--command-line);
}

.command-exit-code {
    border-block-start: 1px solid var(--command-line);
    color: var(--command-muted);
}

.command-prompt,
.command-card[data-command-status='inProgress'] .process-status {
    color: var(--command-accent);
}

.command-card[data-command-status='failed'] .process-status {
    color: var(--ds-color-danger-default);
}
</style>
