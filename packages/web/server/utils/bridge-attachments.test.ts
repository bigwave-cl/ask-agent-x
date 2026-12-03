import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { bridgeAttachmentLimits, bridgeInlineTextBytes } from '@askx/module-feishu-bridge/conversation-contract'
import { decodeBridgeAttachmentName, resolveBridgeAttachments, saveBridgeAttachment } from './bridge-attachments.js'

/** 系统临时目录隔离测试上传。 */
let stateDir: string
/** 本轮请求的固定权限范围。 */
const scope = { chatId: 'group', projectPath: '/project', threadId: 'thread' }
/** PNG 签名供分块与扩展名测试复用。 */
const png = Buffer.from('89504e470d0a1a0a', 'hex')

/** 以分块形式提交测试附件。 */
function upload(name: string, ...chunks: Buffer[]) {
    return saveBridgeAttachment(stateDir, scope, name, Readable.from(chunks))
}

beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'askx-bridge-attachments-'))
    vi.stubGlobal('createError', (data: { statusCode: number, statusMessage: string }) => Object.assign(new Error(data.statusMessage), data))
})

afterEach(async () => {
    await rm(stateDir, { recursive: true, force: true })
    vi.unstubAllGlobals()
})

test('附件仅能由同一群组、项目和会话读取，保留原文件名', async () => {
    /** 真实 UTF-8 文本经过保存和解析。 */
    const saved = await upload('日志.txt', Buffer.from('测试内容'))
    await expect(resolveBridgeAttachments(stateDir, scope, [saved.id])).resolves.toMatchObject({
        attachments: [{ kind: 'text', text: '测试内容', name: '日志.txt' }],
    })
    for (const key of ['chatId', 'projectPath', 'threadId'] as const) {
        await expect(resolveBridgeAttachments(stateDir, { ...scope, [key]: 'other' }, [saved.id])).rejects.toMatchObject({ statusCode: 404 })
    }
    await expect(resolveBridgeAttachments(stateDir, scope, ['../outside'])).rejects.toMatchObject({ statusCode: 404 })
})

test('图片后缀使用实际格式，拒绝无效原生图片和 UTF-8 文本', async () => {
    /** 压缩或浏览器可能保留原展示文件名。 */
    const saved = await upload('picture.jpg', png.subarray(0, 3), png.subarray(3))
    await expect(resolveBridgeAttachments(stateDir, scope, [saved.id])).resolves.toMatchObject({
        attachments: [{ kind: 'image', name: 'picture.jpg', path: join(stateDir, 'attachments', saved.id, 'content.png') }],
    })
    await expect(upload('image.png', Buffer.from('plain text'))).rejects.toMatchObject({ statusCode: 415 })
    await expect(upload('corrupt.txt', Buffer.from([255]))).rejects.toMatchObject({ statusCode: 415 })
    await expect(upload('corrupt.txt', Buffer.from([0]))).rejects.toMatchObject({ statusCode: 415 })
})

test.each([
    { name: 'image.png', kind: 'image', limit: 20, signature: png },
    { name: 'sound.wav', kind: 'audio', limit: 20, signature: Buffer.alloc(0) },
    { name: 'video.mp4', kind: 'video', limit: 200, signature: Buffer.alloc(0) },
    { name: 'archive.zip', kind: 'file', limit: 50, signature: Buffer.alloc(0) },
] as const)('$kind 附件允许恰好 $limit MiB，并拒绝声明或实际超限', async ({ name, kind, limit, signature }) => {
    /** 使用固定小块产生任意边界长度。 */
    async function* chunks(bytes: number) {
        /** 文件体在每次写入后复用同一缓冲区。 */
        const block = Buffer.alloc(1024 * 1024)
        if (signature.length) yield signature
        for (let remaining = bytes - signature.length; remaining > 0; remaining -= block.length) {
            yield block.subarray(0, Math.min(remaining, block.length))
        }
    }
    /** 检查产品边界而非只使用实现常量。 */
    const bytes = limit * 1024 * 1024
    expect(bridgeAttachmentLimits.byKind[kind].maxBytes).toBe(bytes)
    /** 超限长度头不允许开始消费数据流。 */
    const unread = { [Symbol.asyncIterator]: vi.fn(() => chunks(bytes + 1)) }
    await expect(saveBridgeAttachment(stateDir, scope, name, unread, String(bytes + 1))).rejects.toMatchObject({ statusCode: 413 })
    expect(unread[Symbol.asyncIterator]).not.toHaveBeenCalled()
    /** 恰好达上限的文件持久化全部内容。 */
    const saved = await saveBridgeAttachment(stateDir, scope, name, chunks(bytes))
    /** 所有上述非文本类别都由本地路径提供。 */
    const { attachments: [attachment] } = await resolveBridgeAttachments(stateDir, scope, [saved.id])
    if (!attachment || attachment.kind === 'text') throw new Error('Missing attachment path')
    expect(attachment.kind).toBe(kind === 'image' ? 'image' : 'file')
    expect((await lstat(attachment.path)).size).toBe(bytes)
    await expect(saveBridgeAttachment(stateDir, scope, name, chunks(bytes + 1))).rejects.toMatchObject({ statusCode: 413 })
    expect(await readdir(join(stateDir, 'attachments'))).toEqual([saved.id])
})

test('按实际签名限制伪装的图片，并清理断开的上传', async () => {
    /** 半途断开的请求不会提交附件。 */
    async function* disconnected() {
        yield Buffer.from('partial')
        throw new Error('connection aborted')
    }
    await expect(upload('picture.bin', png, Buffer.alloc(bridgeAttachmentLimits.byKind.image.maxBytes))).rejects.toMatchObject({ statusCode: 413 })
    await expect(saveBridgeAttachment(stateDir, scope, 'upload.zip', disconnected())).rejects.toThrow('connection aborted')
    expect(await readdir(join(stateDir, 'attachments'))).toEqual([])
    expect(decodeBridgeAttachmentName(encodeURIComponent('日志.txt'))).toBe('日志.txt')
    expect(() => decodeBridgeAttachmentName(encodeURIComponent('../secret.txt'))).toThrow('Invalid attachment name')
})

test('大文本和通用文件保留扩展名并通过安全的本地路径交给 Agent', async () => {
    /** 多字节字符跨过服务端读取块的边界。 */
    const text = [Buffer.alloc(64 * 1024 - 1, 'a'), Buffer.from('字'), Buffer.alloc(bridgeInlineTextBytes, 'b')]
    /** 每个附件都保留原始名称。 */
    const log = await upload('大文件.LOG', ...text)
    /** 不限通用文件的编码。 */
    const zip = await upload('二进制.zip', Buffer.from([0, 0xff]))
    /** 两个文件的受控本机路径。 */
    const logPath = join(stateDir, 'attachments', log.id, 'file.log')
    const zipPath = join(stateDir, 'attachments', zip.id, 'file.zip')
    await expect(resolveBridgeAttachments(stateDir, scope, [log.id, zip.id])).resolves.toMatchObject({ attachments: [
        { kind: 'file', name: '大文件.LOG', path: logPath },
        { kind: 'file', name: '二进制.zip', path: zipPath },
    ] })
    expect(await readFile(logPath)).toEqual(Buffer.concat(text))
    expect(await readFile(zipPath)).toEqual(Buffer.from([0, 0xff]))
})

test('旧版暂存清单继续解析文本和原生图片', async () => {
    /** 与旧版保存端使用相同的归属摘要。 */
    const hash = createHash('sha256').update(JSON.stringify([scope.chatId, scope.projectPath, scope.threadId])).digest('hex')
    for (const format of ['txt', 'png']) {
        /** 构造早期版本已有的附件记录。 */
        const id = randomUUID()
        /** 旧版附件目录沿用相同布局。 */
        const directory = join(stateDir, 'attachments', id)
        /** 早期清单中的原文件名。 */
        const name = `old.${format}`
        /** 早期版本固定的内容文件路径。 */
        const path = join(directory, `content.${format}`)
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'manifest.json'), JSON.stringify({ name, format, scope: hash }))
        await writeFile(path, format === 'txt' ? 'legacy' : png)
        await expect(resolveBridgeAttachments(stateDir, scope, [id])).resolves.toMatchObject({
            attachments: [format === 'txt' ? { kind: 'text', name, text: 'legacy' } : { kind: 'image', name, path }],
        })
    }
})

test('过期暂存被回收，已提交的附件保留', async () => {
    /** 模拟上一轮未成功发送与已发送的各一个附件。 */
    const staged = await upload('staged.zip', Buffer.from('staged'))
    /** 已发送的附件需要继续可读。 */
    const submitted = await upload('submitted.txt', Buffer.from('submitted'))
    /** 模拟发送接口确认附件进入已提交状态。 */
    const resolved = await resolveBridgeAttachments(stateDir, scope, [submitted.id])
    await resolved.markSubmitted()
    /** 设置过期时间且不等待实际日期推进。 */
    const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    await utimes(join(stateDir, 'attachments', staged.id), past, past)
    await utimes(join(stateDir, 'attachments', submitted.id), past, past)
    await expect(resolveBridgeAttachments(stateDir, scope, [staged.id])).rejects.toMatchObject({ statusCode: 404 })
    await upload('fresh.txt', Buffer.from('fresh'))
    await expect(lstat(join(stateDir, 'attachments', staged.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(resolveBridgeAttachments(stateDir, scope, [submitted.id])).resolves.toMatchObject({ attachments: [{ name: 'submitted.txt' }] })
})

test('进程在内容就位后退出时，未提交的清单可回收残留内容', async () => {
    /** 模拟内容已就位但最终清单尚未提交的上传。 */
    const id = randomUUID()
    /** 进程退出时遗留的附件目录。 */
    const directory = join(stateDir, 'attachments', id)
    /** 附件属于当前会话。 */
    const hash = createHash('sha256').update(JSON.stringify([scope.chatId, scope.projectPath, scope.threadId])).digest('hex')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'manifest.pending.json'), JSON.stringify({ name: 'broken.zip', format: 'file', extension: 'zip', scope: hash }))
    await writeFile(join(directory, 'file.zip'), Buffer.from([0, 0xff]))
    await expect(resolveBridgeAttachments(stateDir, scope, [id])).rejects.toMatchObject({ statusCode: 404 })
    /** 模拟未提交的附件超过保留时长。 */
    const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
    await utimes(directory, past, past)
    await upload('fresh.txt', Buffer.from('fresh'))
    await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
})
