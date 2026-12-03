import { z } from 'zod'
import { bridgeAttachmentLimits } from '@askx/module-feishu-bridge/conversation-contract'
import { bridgeThreadSessionManager } from '../../../../utils/bridge.js'
import { requireBridgeWritableThread } from '../../../../utils/bridge-attachment-context.js'
import { resolveBridgeAttachments } from '../../../../utils/bridge-attachments.js'
import { settingsStore } from '../../../../utils/settings.js'

/** 旧的纯文本请求保持有效，空消息需要同时附带文件。 */
const bodySchema = z.object({
    /** 用户输入的文字。 */
    prompt: z.string().trim().max(20_000),
    /** 飞书群组。 */
    chatId: z.string().min(1),
    /** 当前群组关联的项目。 */
    projectPath: z.string().min(1),
    /** 端到端的客户端消息标识。 */
    clientMessageId: z.string().min(1).max(128),
    /** 当前轮次引用的本地附件。 */
    attachmentIds: z.array(z.string().uuid()).max(bridgeAttachmentLimits.count).default([]),
}).refine(input => input.prompt || input.attachmentIds.length, 'Message or attachment is required')

export default defineEventHandler(async event => {
    /** 待启动轮次所属的会话。 */
    const threadId = z.string().min(1).max(256).parse(getRouterParam(event, 'threadId'))
    /** 已校验的用户输入。 */
    const input = bodySchema.parse(await readBody(event))
    /** 记录该轮消息归属的群名称。 */
    const chatName = await requireBridgeWritableThread(threadId, input.chatId, input.projectPath)
    /** 仅附件请求读取文件存储，禁止跨群组、项目和会话复用。 */
    const resolved = input.attachmentIds.length
        ? await resolveBridgeAttachments((await settingsStore.read()).bridge.paths.stateDir, { threadId, chatId: input.chatId, projectPath: input.projectPath }, [...new Set(input.attachmentIds)])
        : undefined
    /** 消息来源随本轮保存在会话历史中。 */
    const source = { channel: 'web' as const, chatId: input.chatId, projectPath: input.projectPath, senderName: 'Web', chatName, createdAt: new Date().toISOString() }
    try {
        /** 服务端确认的轮次。 */
        const accepted = resolved
            ? await bridgeThreadSessionManager.startTurn(threadId, input.prompt, input.projectPath, input.clientMessageId, source, resolved.attachments)
            : await bridgeThreadSessionManager.startTurn(threadId, input.prompt, input.projectPath, input.clientMessageId, source)
        if (accepted.turnId) await resolved?.markSubmitted().catch(() => console.error('[bridge-chat] Failed to retain submitted attachments'))
        return { ...accepted, ...(await bridgeThreadSessionManager.readConversation(threadId)) }
    }
    catch (error) {
        throw createError({ statusCode: 409, statusMessage: error instanceof Error ? error.message : 'Bridge chat unavailable' })
    }
})
