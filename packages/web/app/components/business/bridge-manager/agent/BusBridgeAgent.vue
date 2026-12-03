<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import BusBridgeConversationHeader from './components/header/AgentHeader.vue'
import BusBridgeMessageList from './components/messages/AgentMessageList.vue'
import BusBridgeComposer from './components/composer/AgentPromptBar.vue'
import { useProvidedAgentCore } from './core/useAgentCore'

/** Agent 容器只接收导航展示上下文。 */
const props = defineProps<{
    /** 当前会话标题。 */ title: string
    /** 当前绑定是否只读。 */ readOnly: boolean
    /** 将标题提交给目录 owner。 */ rename: (name: string) => Promise<boolean>
}>()
/** 新建会话后的焦点入口。 */
const composer = ref<{ focus: () => void } | null>(null)
defineExpose({ focus: () => composer.value?.focus() })
/** 拖入的文件由会话草稿接收。 */
const { addFiles, canCompose } = useProvidedAgentCore()
/** 附件提示的翻译入口。 */
const { t } = useI18n()
/** 记录嵌套子元素的进入次数，跨子元素移动时保持拖放提示。 */
const dragDepth = ref(0)

/** 只接管系统拖入文件。 */
function isFileDrag(event: DragEvent) {
    return Boolean(event.dataTransfer?.types.includes('Files') || event.dataTransfer?.files.length)
}

/** 进入容器时拦截浏览器的文件导航。 */
function enterDrag(event: DragEvent) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (canCompose.value) dragDepth.value++
}

/** 允许容器处理文件拖放，并提示当前是否可添加。 */
function overDrag(event: DragEvent) {
    if (!isFileDrag(event) || !event.dataTransfer) return
    event.preventDefault()
    event.dataTransfer.dropEffect = canCompose.value ? 'copy' : 'none'
}

/** 离开容器时平衡嵌套进入事件。 */
function leaveDrag() {
    dragDepth.value = Math.max(0, dragDepth.value - 1)
}

/** 拖放结束或取消时释放提示。 */
function resetDrag() {
    dragDepth.value = 0
}

/** 将拖入的文件加入草稿。 */
function dropFiles(event: DragEvent) {
    resetDrag()
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (canCompose.value && event.dataTransfer) void addFiles(Array.from(event.dataTransfer.files))
}

watch(canCompose, resetDrag)
useEventListener('blur', resetDrag)
useEventListener('drop', resetDrag)
useEventListener('dragend', resetDrag)
useEventListener('keydown', event => {
    if (event.key === 'Escape') resetDrag()
})
</script>

<template>
    <CsBridgeDetailPanel
        aria-label="AskX Relay"
        class="relative"
        @dragenter="enterDrag"
        @dragover="overDrag"
        @dragleave="leaveDrag"
        @drop="dropFiles"
    >
        <BusBridgeConversationHeader
            :title="title"
            :rename="props.rename"
        />
        <BusBridgeMessageList />
        <BusBridgeComposer
            ref="composer"
            :read-only="readOnly"
        >
            <template
                v-if="$slots['composer-context']"
                #context
            >
                <slot name="composer-context" />
            </template>
        </BusBridgeComposer>
        <div
            v-if="dragDepth > 0"
            role="status"
            class="pointer-events-none absolute inset-1 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-primary/60 bg-background/85 text-sm font-medium text-foreground"
        >
            {{ t('bridge.conversation.attachments.drop') }}
        </div>
    </CsBridgeDetailPanel>
</template>
