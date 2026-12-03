import { z } from 'zod'
import { requireBridgeWritableThread } from '../../../../utils/bridge-attachment-context.js'
import { decodeBridgeAttachmentName, saveBridgeAttachment } from '../../../../utils/bridge-attachments.js'
import { settingsStore } from '../../../../utils/settings.js'

/** 上传时必须指定当前草稿所属的群组和项目。 */
const querySchema = z.object({ chatId: z.string().min(1), projectPath: z.string().min(1) })

export default defineEventHandler(async event => {
    /** 只使用路由中已校验的会话身份。 */
    const threadId = z.string().min(1).max(256).parse(getRouterParam(event, 'threadId'))
    /** 该次上传请求的目标群组和项目。 */
    const { chatId, projectPath } = querySchema.parse(getQuery(event))
    await requireBridgeWritableThread(threadId, chatId, projectPath)
    /** 仅用于展示的原始文件名。 */
    const name = decodeBridgeAttachmentName(getHeader(event, 'x-upload-name'))
    /** 请求流提前达到限制时，保留连接以发送 413 响应。 */
    const request = event.node.req
    /** 使用与会话相同的 Bridge 状态根目录。 */
    const config = await settingsStore.read()
    return saveBridgeAttachment(config.bridge.paths.stateDir, { threadId, chatId, projectPath }, name,
        request.iterator({ destroyOnReturn: false }), getHeader(event, 'content-length'))
        .finally(() => { if (!request.readableEnded) request.resume() })
})
