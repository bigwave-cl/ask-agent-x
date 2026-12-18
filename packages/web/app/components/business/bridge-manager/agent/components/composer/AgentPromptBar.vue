<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import Button from '@/components/ui/button/Button.vue'
import type { FilePreviewItem } from '@/components/common/file-preview/index.vue'
import { resolvePreviewFileIcon } from '@/lib/filePreviewMeta'
import { usePasteFiles } from '@/utils/paste'
import { bridgeAgentPreviewKey } from '../../core/types'
import { useProvidedAgentCore } from '../../core/useAgentCore'

/** 输入草稿与提交动作统一由 Core 持有。 */
const { draft, submitting, canStop, canSend, canCompose, connection, attachments, acceptFiles, addFiles, removeFile, send, interrupt } = useProvidedAgentCore()
/** 上传区与消息区共享的预览弹层与视频裁切队列。 */
const previewContext = inject(bridgeAgentPreviewKey, null)
/** 已为草稿视频生成的异步封面对象 URL，按附件 ID 索引。 */
const videoThumbnailsById = shallowRef<Record<string, string>>({})
/** 每个草稿视频对应的封面裁切取消控制器。 */
const thumbnailAbortControllers = new Map<string, AbortController>()
/** 页面只传入展示上下文。 */
defineProps<{ /** 当前绑定为只读时显示提示。 */ readOnly: boolean }>()
/** DOM 输入及输入法状态。 */
const input = ref<HTMLTextAreaElement | null>(null)
/** 原生文件选择入口。 */
const fileInput = ref<HTMLInputElement | null>(null)
/** 中文输入法组合状态。 */
const composing = ref(false)
/** 翻译入口。 */
const { t } = useI18n()
/** 文件选完后重置原生输入，允许再次选择同一文件。 */
function selectFiles(event: Event) {
    const target = event.currentTarget as HTMLInputElement
    if (canCompose.value && target.files?.length) void addFiles(Array.from(target.files))
    target.value = ''
}
/** 移动端窄屏收紧输入区高度区间，保留更多对话视野。 */
function isCompactViewport(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 639px)').matches
}
/** 触屏设备下回车用于换行，通过发送按钮提交。 */
function isTouchPointer(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}
/** 输入高度跟随内容，按视口尺寸切换移动端与桌面高度边界。 */
function resize() {
    if (!input.value) return
    const minHeight = isCompactViewport() ? 44 : 78
    const maxHeight = isCompactViewport() ? 132 : 218
    input.value.style.height = 'auto'
    input.value.style.height = `${Math.min(maxHeight, Math.max(minHeight, input.value.scrollHeight))}px`
}
/** 中文输入法确认不触发发送；触屏下回车默认换行，桌面保留 Enter 发送。 */
function keydown(event: KeyboardEvent) {
    if (isTouchPointer()) return
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !composing.value) {
        event.preventDefault()
        if (canSend.value) send()
    }
}
/** 取消并释放已移除视频附件的封面裁切任务及对象 URL。 */
function releaseVideoThumbnail(id: string): void {
    const controller = thumbnailAbortControllers.get(id)
    if (controller) {
        controller.abort()
        thumbnailAbortControllers.delete(id)
    }
    const url = videoThumbnailsById.value[id]
    if (!url) return
    URL.revokeObjectURL(url)
    const { [id]: _, ...rest } = videoThumbnailsById.value
    videoThumbnailsById.value = rest
}

/** 同步草稿视频附件的异步封面裁切任务。 */
watch(attachments, list => {
    const activeIds = new Set(list.map(item => item.id))
    for (const existingId of Array.from(thumbnailAbortControllers.keys())) {
        if (!activeIds.has(existingId)) releaseVideoThumbnail(existingId)
    }
    for (const existingId of Object.keys(videoThumbnailsById.value)) {
        if (!activeIds.has(existingId)) releaseVideoThumbnail(existingId)
    }

    if (!previewContext) return
    for (const entry of list) {
        if (entry.kind !== 'video') continue
        if (videoThumbnailsById.value[entry.id] || thumbnailAbortControllers.has(entry.id)) continue

        const controller = new AbortController()
        thumbnailAbortControllers.set(entry.id, controller)
        void previewContext.videoThumbnailQueue.enqueue(entry.file, { signal: controller.signal }).then(blob => {
            if (thumbnailAbortControllers.get(entry.id) === controller) {
                thumbnailAbortControllers.delete(entry.id)
            }
            if (!blob || controller.signal.aborted) return
            if (!attachments.value.some(item => item.id === entry.id)) return
            const previous = videoThumbnailsById.value[entry.id]
            if (previous) URL.revokeObjectURL(previous)
            videoThumbnailsById.value = { ...videoThumbnailsById.value, [entry.id]: URL.createObjectURL(blob) }
        })
    }
}, { immediate: true })

/** 派生当前草稿附件组快照，已打开弹层期间视频封面异步生成也会实时更新。 */
const previewAttachmentItems = computed<FilePreviewItem[]>(() => attachments.value.map(entry => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    size: entry.file.size,
    file: entry.file,
    thumbnailUrl: entry.previewUrl ?? videoThumbnailsById.value[entry.id],
})))

/** 动态挂载打开当前草稿附件组的全屏预览弹层。 */
function openAttachmentPreview(index: number, event: MouseEvent): void {
    if (!previewContext || !attachments.value.length) return
    previewContext.openPreview(previewAttachmentItems, index, event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined)
}

watch(draft, () => { void nextTick(resize) })
watch([input, canCompose], ([textarea, enabled], _, onCleanup) => {
    if (textarea && enabled) onCleanup(usePasteFiles(textarea, addFiles).destroy)
})
useEventListener('resize', resize)
onMounted(resize)
onBeforeUnmount(() => {
    for (const controller of thumbnailAbortControllers.values()) controller.abort()
    thumbnailAbortControllers.clear()
    for (const url of Object.values(videoThumbnailsById.value)) URL.revokeObjectURL(url)
    videoThumbnailsById.value = {}
})
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
    <div class="shrink-0 px-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 sm:px-6 sm:pb-5 sm:pt-2">
        <div class="mx-auto max-w-3xl">
            <div
                v-if="$slots.context || connection !== 'connected'"
                class="mb-2 flex min-h-5 items-center justify-between gap-3 px-1 text-[11px] text-muted-foreground"
            >
                <slot name="context" />
                <span
                    v-if="connection !== 'connected'"
                    class="flex items-center gap-1.5"
                ><span class="size-1.5 rounded-full bg-muted-foreground/50" />{{ t(`bridge.conversation.${connection}`) }}</span>
            </div>
            <form
                class="rounded-[26px] border-[1.5px] border-bridge-border bg-bridge-surface-subtle/75 p-2.5 shadow-[var(--ds-color-bridge-jelly-shadow)] transition-[border-color,box-shadow] hover:border-bridge-accent/55 focus-within:border-bridge-accent focus-within:ring-2 focus-within:ring-bridge-accent/20"
                @submit.prevent="canSend && send()"
            >
                <ul
                    v-if="attachments.length"
                    class="flex flex-nowrap gap-[6px] overflow-x-auto px-2 pb-2 pt-0.5 sm:flex-wrap sm:overflow-visible sm:px-3"
                    :aria-label="t('bridge.conversation.attachments.list')"
                >
                    <li
                        v-for="(attachment, index) in attachments"
                        :key="attachment.id"
                        class="group relative size-12 shrink-0 overflow-hidden rounded-ds-8 border border-border/70 bg-muted/70"
                        :title="attachment.name"
                    >
                        <Button
                            type="button"
                            variant="ghost"
                            square
                            class="relative size-full overflow-hidden rounded-[inherit] p-0"
                            :aria-label="t('bridge.conversation.attachments.preview.open', { name: attachment.name })"
                            @click="openAttachmentPreview(index, $event)"
                        >
                            <img
                                v-if="attachment.previewUrl || videoThumbnailsById[attachment.id]"
                                :src="attachment.previewUrl || videoThumbnailsById[attachment.id]"
                                :alt="attachment.name"
                                class="size-full rounded-[inherit] object-cover"
                            >
                            <Icon
                                v-else
                                :name="resolvePreviewFileIcon(attachment.name, attachment.kind)"
                                class="size-4 text-muted-foreground"
                                aria-hidden="true"
                            />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            square
                            class="absolute right-0 top-0 size-5 min-h-5 rounded-full bg-foreground/75 p-0 text-background opacity-85 transition-opacity hover:bg-foreground sm:size-4 sm:min-h-4 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                            :aria-label="t('bridge.conversation.attachments.remove', { name: attachment.name })"
                            @click.stop="removeFile(attachment.id)"
                        >
                            <Icon
                                name="askx-actions:close"
                                class="size-2.5"
                            />
                        </Button>
                    </li>
                </ul>
                <textarea
                    ref="input"
                    v-model="draft"
                    rows="2"
                    class="block min-h-[44px] max-h-[132px] w-full resize-none border-0 bg-transparent px-2.5 py-2 text-base leading-6 outline-none placeholder:text-muted-foreground/60 sm:min-h-[78px] sm:max-h-[218px] sm:px-3 sm:py-2.5 sm:text-sm sm:leading-[22px]"
                    :placeholder="readOnly ? t('bridge.readOnlyHint') : t('bridge.chatPlaceholder')"
                    :readonly="readOnly"
                    :aria-label="t('bridge.chatPlaceholder')"
                    @input="resize"
                    @keydown="keydown"
                    @compositionstart="composing = true"
                    @compositionend="composing = false"
                />
                <div class="flex items-center justify-between gap-3 px-1 pb-1 pt-1">
                    <input
                        ref="fileInput"
                        hidden
                        type="file"
                        multiple
                        :accept="acceptFiles"
                        @change="selectFiles"
                    >
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-lg"
                        class="rounded-full border border-bridge-border-soft bg-card text-bridge-muted hover:border-bridge-border hover:bg-bridge-surface-subtle hover:text-bridge-ink"
                        :disabled="!canCompose"
                        :aria-label="t('bridge.conversation.attachments.choose')"
                        :title="t('bridge.conversation.attachments.choose')"
                        @click="fileInput?.click()"
                    >
                        <Icon
                            name="askx-actions:paperclip"
                            class="size-4"
                        />
                    </Button>
                    <span
                        v-if="readOnly"
                        class="ml-auto flex items-center gap-1.5 rounded-full border border-bridge-border-soft bg-card px-3 py-1 text-xs font-medium text-bridge-muted"
                    ><Icon name="askx-status:lock" />{{ t('bridge.readOnly') }}</span>
                    <Button
                        v-if="canStop"
                        type="button"
                        size="icon-lg"
                        class="bridge-mint-squishy rounded-full bg-bridge-accent text-bridge-accent-fg hover:bg-bridge-accent-hover"
                        :aria-label="t('bridge.conversation.stop')"
                        @click="interrupt()"
                    >
                        <Icon
                            name="askx-actions:stop"
                            class="text-bridge-accent-fg"
                        />
                    </Button>
                    <Button
                        v-else
                        type="submit"
                        size="icon-lg"
                        class="bridge-mint-squishy rounded-full bg-bridge-accent text-bridge-accent-fg hover:bg-bridge-accent-hover"
                        :disabled="!canSend"
                        :aria-label="t('bridge.send')"
                    >
                        <Icon
                            :name="submitting ? 'askx-status:loading' : 'askx-navigation:arrow-up'"
                            :class="{ 'animate-spin': submitting }"
                            class="text-bridge-accent-fg"
                        />
                    </Button>
                </div>
            </form>
        </div>
    </div>
</template>
