import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { persistLocalBridgeAttachment } from '@askx/module-feishu-bridge/attachment-store'
import { bridgeAttachmentLimits } from '@askx/module-feishu-bridge/conversation-contract'

/** 模拟现有关系与执行所有者，文件存储使用真实临时目录。 */
const mocks = vi.hoisted(() => ({
    config: vi.fn(),
    relations: vi.fn(),
    manager: { startTurn: vi.fn(), readConversation: vi.fn() },
}))
vi.mock('../../utils/settings.js', () => ({ settingsStore: { read: mocks.config } }))
vi.mock('../../utils/bridge-settings.js', () => ({ getBridgeGroupService: () => ({ read: mocks.relations }) }))
vi.mock('../../utils/bridge.js', () => ({ bridgeThreadSessionManager: mocks.manager }))

/** 附件的真实落盘限定在该测试目录。 */
let directory: string
/** 同项目两个会话都允许发消息，附件仍应按会话隔离。 */
const context = { chatId: 'group', projectPath: '/project' }

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'askx-bridge-attachment-api-'))
    vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
    vi.stubGlobal('getRouterParam', (event: { threadId: string }) => event.threadId)
    vi.stubGlobal('getQuery', () => context)
    vi.stubGlobal('getHeader', (_event: unknown, key: string) => key === 'x-upload-name' ? encodeURIComponent('日志.txt') : undefined)
    vi.stubGlobal('readBody', (event: { body: unknown }) => event.body)
    vi.stubGlobal('createError', (data: { statusCode: number, statusMessage: string }) => Object.assign(new Error(data.statusMessage), data))
    mocks.config.mockResolvedValue({ bridge: { paths: { stateDir: directory } } })
    mocks.relations.mockResolvedValue({
        projectGroups: [{ ...context, active: true }],
        threadGroups: [{ ...context, threadId: 'thread' }, { ...context, threadId: 'other' }],
        groups: [{ chatId: 'group', name: 'Test' }],
    })
    mocks.manager.startTurn.mockResolvedValue({ turnId: 'turn' })
    mocks.manager.readConversation.mockResolvedValue({ messages: [] })
})

afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
    vi.resetAllMocks()
    vi.unstubAllGlobals()
})

test('原始请求体上传后，仅当前会话可以单独发送附件', async () => {
    /** 向实际 API handler 传入可迭代的分块体。 */
    const { default: upload } = await import('./threads/[threadId]/attachments.post')
    /** 提交附件与纯文本共用现有 turn handler。 */
    const { default: send } = await import('./threads/[threadId]/turn.post')
    /** 当前会话的上传结果。 */
    const attachment = await upload({ threadId: 'thread', node: { req: Readable.from([Buffer.from('日志样本')]) } } as never)
    expect(attachment).toMatchObject({ id: expect.any(String), name: '日志.txt' })
    /** 附件独发不依赖用户填写提示。 */
    const body = { ...context, prompt: '', attachmentIds: [attachment.id], clientMessageId: 'client' }
    await expect(send({ threadId: 'other', body } as never)).rejects.toMatchObject({ statusCode: 404, data: { code: 'attachment_not_found' } })
    expect(mocks.manager.startTurn).not.toHaveBeenCalled()
    await expect(send({ threadId: 'thread', body } as never)).resolves.toMatchObject({ turnId: 'turn' })
    expect(mocks.manager.startTurn).toHaveBeenCalledWith('thread', '', '/project', 'client', expect.objectContaining(context), [
        { id: attachment.id, kind: 'text', name: '日志.txt', size: Buffer.byteLength('日志样本'), text: '日志样本' },
    ])
})

test('声明超限的上传仍返回 413 并排空连接中的请求体', async () => {
    /** 使用上传入口测试提前退出时的请求流行为。 */
    const { default: upload } = await import('./threads/[threadId]/attachments.post')
    vi.stubGlobal('getHeader', (_event: unknown, key: string) => {
        if (key === 'x-upload-name') return 'file.mp4'
        if (key === 'content-length') return String(bridgeAttachmentLimits.byKind.video.maxBytes + 1)
    })
    /** 收到超限声明时不写盘，仍消费已经到达的请求体。 */
    const req = Readable.from([Buffer.from('body')])
    const ended = new Promise<void>(resolve => req.once('end', resolve))
    await expect(upload({ threadId: 'thread', node: { req } } as never)).rejects.toMatchObject({ statusCode: 413, data: { code: 'attachment_too_large' } })
    await ended
    expect(await readdir(directory)).toEqual([])
})

test('单个轮次允许 20 个附件，第 21 个在启动轮次前被拒绝', async () => {
    /** 使用真实路由和附件存储准备 21 个独立附件。 */
    const { default: upload } = await import('./threads/[threadId]/attachments.post')
    const { default: send } = await import('./threads/[threadId]/turn.post')
    /** 附件使用唯一的服务器 ID，避免去重掩盖数量验证。 */
    const attachments = await Promise.all(Array.from({ length: 21 }, () => upload({
        threadId: 'thread', node: { req: Readable.from([Buffer.from('test')]) },
    } as never)))
    /** 提交 21 个附件时验证发生在开始轮次前。 */
    const body = { ...context, prompt: '', attachmentIds: attachments.map(item => item.id), clientMessageId: 'client' }
    await expect(send({ threadId: 'thread', body } as never)).rejects.toMatchObject({ issues: [expect.objectContaining({ code: 'too_big', maximum: 20 })] })
    expect(mocks.manager.startTurn).not.toHaveBeenCalled()
    await expect(send({ threadId: 'thread', body: { ...body, attachmentIds: body.attachmentIds.slice(0, 20) } } as never)).resolves.toMatchObject({ turnId: 'turn' })
    expect(mocks.manager.startTurn.mock.calls[0]?.[5]).toHaveLength(20)
})

test('飞书端落盘的 PNG 与 GIF 可通过预览与下载接口按作用域流式读取', async () => {
    const sourceDir = await mkdtemp(join(tmpdir(), 'askx-feishu-src-'))
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
    const pngPath = join(sourceDir, '0-a.png')
    const gifPath = join(sourceDir, '1-b.gif')
    await writeFile(pngPath, pngBytes)
    await writeFile(gifPath, gifBytes)

    try {
        const scope = { ...context, threadId: 'thread' }
        const savedPng = await persistLocalBridgeAttachment(directory, scope, pngPath, 'feishu-image-1.png', { markSubmitted: true })
        const savedGif = await persistLocalBridgeAttachment(directory, scope, gifPath, 'error.gif', { markSubmitted: true })

        const headers = new Map<string, string | number>()
        vi.stubGlobal('setResponseHeader', (_event: unknown, key: string, value: string | number) => { headers.set(key, value) })
        vi.stubGlobal('sendStream', async (_event: unknown, stream: AsyncIterable<Buffer>) => {
            const chunks: Buffer[] = []
            for await (const chunk of stream) chunks.push(chunk)
            return Buffer.concat(chunks)
        })

        const { default: getAttachment } = await import('./threads/[threadId]/attachments/[attachmentId].get')
        const invokeGet = async (params: { threadId: string, attachmentId: string, download?: '0' | '1' }) => {
            headers.clear()
            vi.stubGlobal('getRouterParam', (_event: unknown, key: string) => key === 'threadId' ? params.threadId : params.attachmentId)
            vi.stubGlobal('getQuery', () => ({ ...context, ...(params.download ? { download: params.download } : {}) }))
            vi.stubGlobal('getHeader', () => undefined)
            return await getAttachment({ node: { res: { statusCode: 200 } } } as never) as Buffer
        }

        const inlinePng = await invokeGet({ threadId: 'thread', attachmentId: savedPng.id })
        expect(inlinePng).toEqual(pngBytes)
        expect(headers.get('Content-Type')).toBe('image/png')
        expect(headers.get('Content-Disposition')).toContain('inline;')
        expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
        expect(headers.get('Cache-Control')).toBe('private, max-age=3600')

        const inlineGif = await invokeGet({ threadId: 'thread', attachmentId: savedGif.id })
        expect(inlineGif).toEqual(gifBytes)
        expect(headers.get('Content-Type')).toBe('image/gif')
        expect(headers.get('Content-Disposition')).toContain('inline;')

        const downloadGif = await invokeGet({ threadId: 'thread', attachmentId: savedGif.id, download: '1' })
        expect(downloadGif).toEqual(gifBytes)
        expect(headers.get('Content-Disposition')).toContain('attachment;')

        await expect(invokeGet({ threadId: 'other', attachmentId: savedPng.id })).rejects.toMatchObject({
            statusCode: 404,
            data: { code: 'attachment_not_found' },
        })
    }
    finally {
        await rm(sourceDir, { recursive: true, force: true })
    }
})
