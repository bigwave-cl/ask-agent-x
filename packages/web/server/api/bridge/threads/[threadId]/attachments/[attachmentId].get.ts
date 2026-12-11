import { z } from 'zod'
import { requireBridgeReadableThread } from '../../../../../utils/bridge-attachment-context.js'
import { openBridgeAttachment } from '../../../../../utils/bridge-attachments.js'
import { settingsStore } from '../../../../../utils/settings.js'

/** 读取或下载历史附件时必须校验群组、项目与会话归属。 */
const querySchema = z.object({
    chatId: z.string().min(1),
    projectPath: z.string().min(1),
    download: z.enum(['0', '1']).optional(),
})

/** 解析单个字节区间 Range 请求头，支持音视频播放器分段加载与拖动进度条。 */
function parseSingleByteRange(header: string | undefined, size: number): { start: number, end: number } | null {
    if (!header || size <= 0) return null
    const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
    if (!match) return null
    const [, rawStart, rawEnd] = match
    if (!rawStart && !rawEnd) return null

    let start: number
    let end: number
    if (!rawStart) {
        const suffixLength = Number(rawEnd)
        if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null
        start = Math.max(0, size - suffixLength)
        end = size - 1
    }
    else {
        start = Number(rawStart)
        end = rawEnd ? Math.min(size - 1, Number(rawEnd)) : size - 1
    }

    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) return null
    return { start, end }
}

/** 构造 RFC 5987 安全 Content-Disposition 头。 */
function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
    const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'attachment'
    return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

export default defineEventHandler(async event => {
    const threadId = z.string().min(1).max(256).parse(getRouterParam(event, 'threadId'))
    const attachmentId = z.string().uuid().parse(getRouterParam(event, 'attachmentId'))
    const { chatId, projectPath, download } = querySchema.parse(getQuery(event))

    await requireBridgeReadableThread(threadId, chatId, projectPath)
    const config = await settingsStore.read()
    const opened = await openBridgeAttachment(config.bridge.paths.stateDir, { threadId, chatId, projectPath }, attachmentId)

    const isDownload = download === '1'
    const rangeHeader = getHeader(event, 'range')
    const range = !isDownload ? parseSingleByteRange(rangeHeader, opened.size) : null

    if (rangeHeader && !isDownload && !range) {
        await opened.handle.close()
        setResponseHeader(event, 'Content-Range', `bytes */${opened.size}`)
        throw createError({ statusCode: 416, statusMessage: 'Range Not Satisfiable' })
    }

    setResponseHeader(event, 'Content-Type', opened.contentType)
    setResponseHeader(event, 'X-Content-Type-Options', 'nosniff')
    setResponseHeader(event, 'Content-Security-Policy', 'sandbox')
    setResponseHeader(event, 'Accept-Ranges', 'bytes')
    setResponseHeader(event, 'Cache-Control', 'private, max-age=3600')
    setResponseHeader(event, 'Content-Disposition', buildContentDisposition(isDownload ? 'attachment' : 'inline', opened.name))

    if (range) {
        const length = range.end - range.start + 1
        event.node.res.statusCode = 206
        setResponseHeader(event, 'Content-Range', `bytes ${range.start}-${range.end}/${opened.size}`)
        setResponseHeader(event, 'Content-Length', length)
        return sendStream(event, opened.handle.createReadStream({ start: range.start, end: range.end, autoClose: true }))
    }

    setResponseHeader(event, 'Content-Length', opened.size)
    return sendStream(event, opened.handle.createReadStream({ autoClose: true }))
})
