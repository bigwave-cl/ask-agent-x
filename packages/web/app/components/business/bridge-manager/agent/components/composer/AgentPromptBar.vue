<script setup lang="ts">
import Button from '@/components/ui/button/Button.vue'
import { usePasteFiles } from '@/utils/paste'
import { useProvidedAgentCore } from '../../core/useAgentCore'

/** 输入草稿与提交动作统一由 Core 持有。 */
const { draft, submitting, canStop, canSend, canCompose, connection, attachments, acceptFiles, addFiles, removeFile, send, interrupt } = useProvidedAgentCore()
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
/** 输入高度跟随内容，保留 PG 输入区的高度边界。 */
function resize() {
    if (!input.value) return
    input.value.style.height = 'auto'
    input.value.style.height = `${Math.min(218, Math.max(78, input.value.scrollHeight))}px`
}
/** 中文输入法确认不触发发送，Shift+Enter 保留换行。 */
function keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !composing.value) {
        event.preventDefault()
        if (canSend.value) send()
    }
}
watch(draft, () => { void nextTick(resize) })
watch([input, canCompose], ([textarea, enabled], _, onCleanup) => {
    if (textarea && enabled) onCleanup(usePasteFiles(textarea, addFiles).destroy)
})
onMounted(resize)
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
    <div class="shrink-0 px-3 pb-3 pt-2 sm:px-6 sm:pb-5">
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
                class="rounded-[20px] border border-border/70 bg-card p-2 shadow-sm transition-[border-color,box-shadow] hover:border-border focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/10"
                @submit.prevent="canSend && send()"
            >
                <ul
                    v-if="attachments.length"
                    class="flex flex-wrap gap-[6px] px-3 pb-2"
                    :aria-label="t('bridge.conversation.attachments.list')"
                >
                    <li
                        v-for="attachment in attachments"
                        :key="attachment.id"
                        class="group relative size-12 shrink-0 overflow-hidden rounded-ds-8 border border-border/70 bg-muted/70"
                        :title="attachment.name"
                    >
                        <img
                            v-if="attachment.previewUrl"
                            :src="attachment.previewUrl"
                            :alt="attachment.name"
                            class="size-full rounded-[inherit] object-cover"
                        >
                        <Icon
                            v-else
                            name="askx-objects:file"
                            class="absolute left-1/2 top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 text-muted-foreground"
                        />
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            square
                            class="absolute right-0 top-0 size-4 min-h-4 rounded-full bg-foreground/70 p-0 text-background opacity-70 transition-opacity hover:bg-foreground sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100"
                            :aria-label="t('bridge.conversation.attachments.remove', { name: attachment.name })"
                            @click="removeFile(attachment.id)"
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
                    rows="3"
                    class="block min-h-[78px] max-h-[218px] w-full resize-none border-0 bg-transparent px-3 py-2.5 text-sm leading-[22px] outline-none placeholder:text-muted-foreground/60"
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
                        class="rounded-[8px]"
                        :disabled="!canCompose"
                        :aria-label="t('bridge.conversation.attachments.choose')"
                        :title="t('bridge.conversation.attachments.choose')"
                        @click="fileInput?.click()"
                    >
                        <Icon
                            name="askx-actions:paperclip"
                            class="text-muted-foreground"
                        />
                    </Button>
                    <span
                        v-if="readOnly"
                        class="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground"
                    ><Icon name="askx-status:lock" />{{ t('bridge.readOnly') }}</span>
                    <Button
                        v-if="canStop"
                        type="button"
                        size="icon-lg"
                        class="rounded-[8px]"
                        :aria-label="t('bridge.conversation.stop')"
                        @click="interrupt()"
                    >
                        <Icon
                            name="askx-actions:stop"
                            class="text-white"
                        />
                    </Button>
                    <Button
                        v-else
                        type="submit"
                        size="icon-lg"
                        class="rounded-[8px]"
                        :disabled="!canSend"
                        :aria-label="t('bridge.send')"
                    >
                        <Icon
                            :name="submitting ? 'askx-status:loading' : 'askx-navigation:arrow-up'"
                            :class="{ 'animate-spin': submitting }"
                            class="text-white"
                        />
                    </Button>
                </div>
            </form>
        </div>
    </div>
</template>
