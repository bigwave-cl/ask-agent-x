<script setup lang="ts">
import { getBridgeAttachmentKind, type BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import type { FilePreviewItem } from '@/components/common/file-preview/index.vue'
import { Button } from '@/components/ui/button'
import { resolvePreviewFileIcon } from '@/lib/filePreviewMeta'
import { bridgeAgentPreviewKey, type MessageRenderCompletePayload } from '../../core/types'
import { useProvidedAgentCore } from '../../core/useAgentCore'
import AgentSourceAvatar from './AgentSourceAvatar.vue'

/** 正文与来源只消费标准消息。 */
const props = defineProps<{
    /** 当前标准消息。 */
    item: BridgeConversationItem
    /** 公开过程沿用助手正文样式。 */
    process?: boolean
}>()
/** 异步正文完成后通知列表重新测量。 */
const emit = defineEmits<{ 'render-complete': [payload: MessageRenderCompletePayload] }>()
/** 翻译入口。 */
const { t } = useI18n()
/** 当前会话线程与上下文身份，用于拼接服务端受控附件地址。 */
const core = useProvidedAgentCore()
/** 页面唯一全屏预览动态挂载入口。 */
const previewContext = inject(bridgeAgentPreviewKey, null)

/** 构造当前用户消息的可预览附件列表，兼容仅有 attachmentNames 的旧历史记录。 */
const previewAttachments = computed<FilePreviewItem[]>(() => {
    const threadId = core.threadId.value
    const chatId = props.item.source?.chatId || core.context.value.chatId
    const projectPath = props.item.source?.projectPath || core.context.value.projectPath
    const buildUrl = (attachmentId: string, download = false) => {
        if (!threadId || !chatId || !projectPath) return undefined
        const params = new URLSearchParams({ chatId, projectPath })
        if (download) params.set('download', '1')
        return `/api/bridge/threads/${encodeURIComponent(threadId)}/attachments/${encodeURIComponent(attachmentId)}?${params.toString()}`
    }

    if (props.item.attachments?.length) {
        return props.item.attachments.map(attachment => {
            const url = buildUrl(attachment.id, false)
            const downloadUrl = buildUrl(attachment.id, true)
            return {
                id: attachment.id,
                name: attachment.name,
                kind: attachment.kind,
                size: attachment.size,
                url,
                downloadUrl,
                thumbnailUrl: attachment.kind === 'image' ? url : undefined,
            }
        })
    }

    return (props.item.attachmentNames ?? []).map((name, index) => ({
        id: `${props.item.id}-legacy-${index}`,
        name,
        kind: getBridgeAttachmentKind(name),
    }))
})

/** 点击消息气泡中的任意附件时，以该消息的全部附件为一组动态挂载打开全屏预览。 */
function openMessageAttachmentPreview(index: number, event: MouseEvent): void {
    if (!previewContext || !previewAttachments.value.length) return
    previewContext.openPreview(
        previewAttachments,
        index,
        event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined,
    )
}

/** 标准布局通知。 */
function complete() { emit('render-complete', { messageId: props.item.id }) }
</script>

<template>
    <div
        v-if="item.role === 'user' && !process"
        class="flex flex-col items-end gap-2"
    >
        <AgentSourceAvatar
            :source="item.source"
            :created-at="item.createdAt"
        />
        <div class="max-w-[92%] rounded-[20px] rounded-tr-md bg-bridge-message-surface px-3.5 py-2.5 text-sm leading-[22px] text-bridge-message-text shadow-sm sm:max-w-[85%] sm:rounded-[22px] sm:px-5 sm:py-3.5">
            <ul
                v-if="previewAttachments.length"
                class="flex flex-wrap gap-1.5"
                :class="{ 'mb-2': item.content }"
                :aria-label="t('bridge.conversation.attachments.list')"
            >
                <li
                    v-for="(attachment, index) in previewAttachments"
                    :key="attachment.id"
                    class="min-w-0 max-w-full"
                >
                    <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-auto max-w-full justify-start gap-1.5 rounded-lg border border-ds-auth-border bg-ds-text-white/8 px-2 py-1 text-left font-normal text-bridge-message-text hover:border-ds-text-white/30 hover:bg-ds-text-white/15 hover:text-bridge-message-text"
                        :aria-label="t('bridge.conversation.attachments.preview.open', { name: attachment.name })"
                        :title="attachment.name"
                        @click="openMessageAttachmentPreview(index, $event)"
                    >
                        <img
                            v-if="attachment.thumbnailUrl"
                            :src="attachment.thumbnailUrl"
                            :alt="attachment.name"
                            class="size-5 shrink-0 rounded object-cover"
                            loading="lazy"
                        >
                        <Icon
                            v-else
                            :name="resolvePreviewFileIcon(attachment.name, attachment.kind)"
                            class="size-3.5 shrink-0"
                            aria-hidden="true"
                        />
                        <span class="truncate">{{ attachment.name }}</span>
                    </Button>
                </li>
            </ul>
            <p
                v-if="item.content || !previewAttachments.length"
                class="whitespace-pre-wrap break-words"
            >
                {{ item.content || t('bridge.conversation.imageMessage') }}
            </p>
            <Icon
                v-if="item.status === 'failed'"
                name="askx-status:warning"
                class="mt-2 text-destructive"
                :aria-label="t('bridge.conversation.failed')"
            />
        </div>
    </div>
    <div
        v-else-if="item.kind === 'message' || process"
        class="min-w-0 overflow-x-hidden px-1 py-1 text-sm leading-[22px]"
    >
        <BusMdcRender
            :value="item.content"
            :cache-key="item.id"
            @resolve="complete"
        />
    </div>
</template>
