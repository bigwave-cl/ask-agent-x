import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rmdir, unlink, utimes, writeFile, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import {
  bridgeAttachmentLimits,
  bridgeImageExtensions,
  bridgeInlineTextBytes,
  bridgeTextExtensions,
  getBridgeAttachmentExtension,
  getBridgeAttachmentKind,
  type BridgeConversationAttachment,
  type BridgeTurnAttachment,
} from './conversation-contract.js'

/** 未成功提交的附件保留一天供重试。 */
const stagedLifetimeMs = 24 * 60 * 60 * 1000
/** 附件 ID 只能由服务端生成，禁止使用任意路径。 */
const attachmentId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
/** 文件引用只保留安全的原始扩展名。 */
const safeExtension = /^[a-z0-9]{1,16}$/
/** 上传完成前的内部文件名。 */
const partialContent = 'content.upload'
/** 最终内容就位前保存的清单，供失败回收定位内容文件。 */
const pendingManifest = 'manifest.pending.json'

/** 附件记录只保存服务端确认的展示名称、类型、大小及归属。 */
const manifestSchema = z.object({
  /** 附件展示名称。 */
  name: z.string(),
  /** 已完成校验的存储格式。 */
  format: z.enum(['png', 'jpg', 'webp', 'txt', 'file']),
  /** 通用文件存储所用的受控扩展名。 */
  extension: z.string().regex(safeExtension).optional(),
  /** 附件字节数，兼容早期未记录大小的清单。 */
  size: z.number().int().nonnegative().optional(),
  /** 群组、项目和会话的组合身份。 */
  scope: z.string(),
})

/** 在线预览和下载返回的常见安全 MIME 映射。 */
const previewMimeByExtension: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  apng: 'image/apng',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  weba: 'audio/webm',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
}

/** 服务端已校验且可供安全流式读取的附件句柄元数据。 */
export interface OpenedBridgeAttachment {
  /** 附件原始展示名称。 */
  readonly name: string
  /** 文件实际字节大小。 */
  readonly size: number
  /** 供浏览器预览或下载的 MIME 类型。 */
  readonly contentType: string
  /** 禁止符号链接打开的只读文件句柄，由调用方负责关闭。 */
  readonly handle: FileHandle
}

/** 已持久化且绑定会话作用域的附件元信息。 */
export interface PersistedBridgeAttachment {
  /** 服务端生成的受控附件标识。 */
  readonly id: string
  /** 安全归一化后的展示名称。 */
  readonly name: string
  /** 供前端卡片展示的附件类别。 */
  readonly kind: BridgeConversationAttachment['kind']
  /** 文件实际字节大小。 */
  readonly size: number
  /** 持久化目录内受控内容文件的绝对路径。 */
  readonly path: string
}

/** 附件存储与权限校验失败时抛出的标准错误，便于入口层映射响应码。 */
export class BridgeAttachmentError extends Error {
  /** 对应的 HTTP 状态码。 */
  readonly statusCode: number
  /** 面向调用方与多语言文案的稳定错误码。 */
  readonly code: string

  /**
   * 构造附件领域错误。
   * @param statusCode 语义对应的 HTTP 状态码。
   * @param code 客户端可翻译的稳定错误码。
   * @param message 错误说明文本。
   */
  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.name = 'BridgeAttachmentError'
    this.statusCode = statusCode
    this.code = code
  }
}

/** 附件存储格式，兼容早期图片与文本记录。 */
type AttachmentFormat = z.infer<typeof manifestSchema>['format']
/** 以内容识别的本机图片格式。 */
type ImageFormat = Extract<AttachmentFormat, 'png' | 'jpg' | 'webp'>

/** 与会话权限验证绑定的附件归属。 */
export interface BridgeAttachmentScope {
  /** 飞书群组身份。 */
  chatId: string
  /** 已验证的项目路径。 */
  projectPath: string
  /** Codex 会话。 */
  threadId: string
}

/** 将外部输入的原始展示名收口为单段安全文件名。 */
function sanitizeLocalAttachmentName(rawName: string, fallbackPath: string): string {
  const cleaned = [...rawName.replace(/[/\\]+/g, '_')]
    .filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join('')
    .trim()
    .slice(0, 255)
  if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned
  const fallback = [...basename(fallbackPath).replace(/[/\\]+/g, '_')]
    .filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join('')
    .trim()
    .slice(0, 255)
  if (fallback && fallback !== '.' && fallback !== '..') return fallback
  return 'attachment'
}

/**
 * 校验并解码跨请求传入的附件展示名称，存储时只使用服务端生成的 UUID。
 * @param raw URL 编码后的原始文件名。
 * @returns 校验通过的原始文件名。
 */
export function decodeBridgeAttachmentName(raw?: string): string {
  /** 解码后的原始显示名。 */
  let name = ''
  try { name = decodeURIComponent(raw ?? '') }
  catch { /* 无效编码统一按名称错误处理。 */ }
  if (!name || name.length > 255 || !name.trim() || name === '.' || name === '..' || /[/\\]/.test(name) || [...name].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new BridgeAttachmentError(400, 'invalid_attachment_name', 'Invalid attachment name')
  }
  return name
}

/** 同时供声明长度和实际上传长度执行的限制。 */
function assertAttachmentSize(size: number, limit: number): void {
  if (size > limit) throw new BridgeAttachmentError(413, 'attachment_too_large', 'Attachment exceeds the size limit')
}

/** 只从上传前缀识别可直接提交给 Codex 的图片格式。 */
function detectImageFormat(data: Buffer): ImageFormat | undefined {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpg'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
}

/** 分块检查文本编码，避免把大文本一次性载入内存。 */
async function validateAttachmentText(handle: FileHandle): Promise<void> {
  /** 保留跨块的 UTF-8 多字节字符状态。 */
  const decoder = new TextDecoder('utf-8', { fatal: true })
  /** 固定大小的读取缓冲区。 */
  const buffer = Buffer.alloc(64 * 1024)
  /** 已校验的文件字节数。 */
  let position = 0
  try {
    while (true) {
      /** 当前读取块的有效字节数。 */
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (!bytesRead) break
      /** 本次读取的实际内容。 */
      const chunk = buffer.subarray(0, bytesRead)
      if (chunk.includes(0)) throw new BridgeAttachmentError(415, 'unsupported_attachment', 'Attachment must be UTF-8 text')
      decoder.decode(chunk, { stream: true })
      position += bytesRead
    }
    decoder.decode()
  }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw new BridgeAttachmentError(415, 'unsupported_attachment', 'Attachment must be UTF-8 text')
  }
}

/** 只使用已校验的格式和扩展名生成内部内容路径。 */
function attachmentContentName(format: AttachmentFormat, extension?: string): string {
  if (format !== 'file') return `content.${format}`
  return extension ? `file.${extension}` : 'file'
}

/** 使用摘要绑定归属，避免业务路径参与文件路径生成。 */
function attachmentScope(scope: BridgeAttachmentScope): string {
  return createHash('sha256').update(JSON.stringify([scope.chatId, scope.projectPath, scope.threadId])).digest('hex')
}

/** 读取普通文件且不跟随符号链接。 */
async function readAttachmentFile(path: string): Promise<Buffer> {
  /** 并发替换时仍禁止跟随链接。 */
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Invalid attachment record')
    return await handle.readFile()
  }
  finally { await handle.close() }
}

/** 读取服务端持久化的附件清单。 */
async function readAttachmentManifest(directory: string, file = 'manifest.json') {
  return manifestSchema.parse(JSON.parse((await readAttachmentFile(join(directory, file))).toString('utf8')))
}

/** 仅删除暂存文件和清单记录的内容文件，避免递归删除任意内容。 */
async function removeStaged(directory: string, contentName?: string): Promise<void> {
  /** 该附件事务管理的固定文件和已确认的最终文件。 */
  const files = ['manifest.json', pendingManifest, partialContent]
  if (contentName) files.push(contentName)
  await Promise.all(files.map(file => unlink(join(directory, file)).catch(() => undefined)))
  await rmdir(directory).catch(() => undefined)
}

/** 清理过期暂存和进程中断留下的附件目录。 */
async function pruneStaged(root: string): Promise<void> {
  /** 服务独占目录中由服务生成的暂存项。 */
  const entries = await readdir(root, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || !attachmentId.test(entry.name)) continue
    /** 该 ID 的本地目录。 */
    const directory = join(root, entry.name)
    /** 提交前续期及提交标记创建均会更新目录时间。 */
    const info = await lstat(directory).catch(() => undefined)
    if (!info?.isDirectory() || Date.now() - info.mtimeMs < stagedLifetimeMs) continue
    if (await lstat(join(directory, 'submitted')).catch(() => undefined)) continue
    /** 回收时从有效清单确定该目录所拥有的最终文件。 */
    const manifest = await readAttachmentManifest(directory).catch(() => readAttachmentManifest(directory, pendingManifest).catch(() => undefined))
    if (!manifest && !(await lstat(join(directory, partialContent)).catch(() => undefined))?.isFile()) continue
    await removeStaged(directory, manifest && attachmentContentName(manifest.format, manifest.extension))
  }
}

/**
 * 本地接收流式附件内容，以随机 UUID 标识并纳入未提交保留期。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param name 经校验的展示文件名。
 * @param stream 二进制分块输入流。
 * @param contentLength 可选的声明字节长度。
 * @returns 已保存的附件标识和名称。
 */
export async function saveBridgeAttachment(stateDir: string, scope: BridgeAttachmentScope, name: string, stream: AsyncIterable<Uint8Array>, contentLength?: string): Promise<{ id: string; name: string }> {
  /** 按文件名选择初始上限，图片签名可进一步收紧。 */
  let limit: number = bridgeAttachmentLimits.byKind[getBridgeAttachmentKind(name)].maxBytes
  /** 未提供长度头时仍会对实际分块计数。 */
  const declaredSize = Number(contentLength)
  assertAttachmentSize(declaredSize, limit)
  /** 用户文件名中的小写扩展名。 */
  const extension = getBridgeAttachmentExtension(name)
  /** 需验证 UTF-8 编码的文本扩展名。 */
  const isText = bridgeTextExtensions.some(value => value === extension)
  /** 与 Bridge 状态目录同属本机。 */
  const root = join(stateDir, 'attachments')
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid attachment storage')
  await pruneStaged(root)
  /** 不承载任何路径信息的附件 ID。 */
  const id = randomUUID()
  /** 当前上传独占的目录。 */
  const directory = join(root, id)
  await mkdir(directory, { mode: 0o700 })
  /** 内容就位后用于回滚的受控文件名。 */
  let contentName: string | undefined
  try {
    /** 未验证的上传内容先写入暂存文件。 */
    const path = join(directory, partialContent)
    /** 暂存句柄可顺序写入，同时支持之后的文本校验。 */
    const handle = await open(path, 'wx+', 0o600)
    /** 只缓存识别图片签名所需的字节。 */
    const signature = Buffer.alloc(12)
    /** 当前已接收的实际字节数。 */
    let size = 0
    /** 从上传内容识别的原生图片格式。 */
    let image: ImageFormat | undefined
    try {
      for await (const chunk of stream) {
        if (size < signature.length) {
          signature.set(chunk.subarray(0, signature.length - size), size)
          image = detectImageFormat(signature)
          if (image) {
            limit = Math.min(limit, bridgeAttachmentLimits.byKind.image.maxBytes)
            assertAttachmentSize(declaredSize, limit)
          }
        }
        size += chunk.byteLength
        assertAttachmentSize(size, limit)
        await handle.writeFile(chunk)
      }
      if (!size) throw new BridgeAttachmentError(400, 'unsupported_attachment', 'Empty attachment')
      if (!image && bridgeImageExtensions.some(value => value === extension)) {
        throw new BridgeAttachmentError(415, 'unsupported_attachment', 'Attachment format is unsupported')
      }
      if (!image && isText) await validateAttachmentText(handle)
    }
    finally { await handle.close() }
    /** 大文本和其他附件交给 Agent 按本机路径访问。 */
    const format = image ?? (isText && size <= bridgeInlineTextBytes ? 'txt' : 'file')
    /** 通用文件仅保留安全扩展名，显示名称始终取原名称。 */
    const storedExtension = format === 'file' && safeExtension.test(extension) ? extension : undefined
    contentName = attachmentContentName(format, storedExtension)
    /** 内容就位后才原子提交最终清单。 */
    const prepared = join(directory, pendingManifest)
    await writeFile(prepared, JSON.stringify({ name, format, extension: storedExtension, size, scope: attachmentScope(scope) }), { mode: 0o600, flag: 'wx' })
    await rename(path, join(directory, contentName))
    await rename(prepared, join(directory, 'manifest.json'))
  }
  catch (error) {
    await removeStaged(directory, contentName)
    throw error
  }
  return { id, name }
}

/**
 * 将已落盘的本机临时附件持久化到 Bridge 附件存储，并绑定会话作用域以供实时和历史预览。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param localPath 已校验下载完成等待纳管的本机文件路径。
 * @param rawName 外部来源提供的原始文件名，内部会自动归一化为单段安全名称。
 * @param options 持久化选项；默认立即写入 submitted 标记，避免 24 小时后被暂存回收。
 * @returns 持久化后的受控附件信息，可直接写入会话记录并交给 Codex 读取。
 */
export async function persistLocalBridgeAttachment(
  stateDir: string,
  scope: BridgeAttachmentScope,
  localPath: string,
  rawName: string,
  options?: { markSubmitted?: boolean },
): Promise<PersistedBridgeAttachment> {
  const safeName = sanitizeLocalAttachmentName(rawName, localPath)
  const handle = await open(localPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let id: string
  let fileSize: number
  try {
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) throw new BridgeAttachmentError(400, 'unsupported_attachment', 'Local attachment path is not a regular file')
    fileSize = fileStat.size
    const stream = handle.createReadStream({ autoClose: false })
    const saved = await saveBridgeAttachment(stateDir, scope, safeName, stream, String(fileStat.size))
    id = saved.id
  }
  finally {
    await handle.close().catch(() => undefined)
  }
  const directory = join(stateDir, 'attachments', id)
  const manifest = await readAttachmentManifest(directory)
  const contentPath = join(directory, attachmentContentName(manifest.format, manifest.extension))
  if (options?.markSubmitted ?? true) {
    await writeFile(join(directory, 'submitted'), '', { flag: 'wx', mode: 0o600 })
      .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  }
  const kind: BridgeConversationAttachment['kind'] = manifest.format === 'png' || manifest.format === 'jpg' || manifest.format === 'webp'
    ? 'image'
    : getBridgeAttachmentKind(safeName)
  return {
    id,
    name: manifest.name,
    kind,
    size: manifest.size ?? fileSize,
    path: contentPath,
  }
}

/**
 * 解析已验证会话可访问的附件，并返回提交确认操作。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param ids 待解析的附件 UUID 列表。
 * @returns 已解析的附件列表以及确认提交标记函数。
 */
export async function resolveBridgeAttachments(stateDir: string, scope: BridgeAttachmentScope, ids: readonly string[]) {
  /** 当前会话的唯一附件归属。 */
  const expectedScope = attachmentScope(scope)
  /** 已由服务端解析的附件及其持久目录。 */
  const resolved = await Promise.all(ids.map(async id => {
    try {
      if (!attachmentId.test(id)) throw new Error('Invalid attachment ID')
      /** 受控的附件目录。 */
      const directory = join(stateDir, 'attachments', id)
      /** 目录信息用于校验类型及待提交保留期。 */
      const info = await lstat(directory)
      if (!info.isDirectory()) throw new Error('Invalid attachment directory')
      /** 已提交的附件需要继续供历史访问。 */
      const submitted = await lstat(join(directory, 'submitted')).catch(() => undefined)
      if (!submitted && Date.now() - info.mtimeMs >= stagedLifetimeMs) throw new Error('Attachment expired')
      /** 元数据由保存端生成，解析时仍校验结构。 */
      const manifest = await readAttachmentManifest(directory)
      if (manifest.scope !== expectedScope) throw new Error('Invalid attachment scope')
      /** 路径仅由内部目录和已校验后缀构造。 */
      const path = join(directory, attachmentContentName(manifest.format, manifest.extension))
      const fileStat = await lstat(path)
      if (!fileStat.isFile()) throw new Error('Invalid attachment file')
      if (!submitted) {
        /** 发起轮次前续期，避免同批上传清理仍在使用的附件。 */
        const now = new Date()
        await utimes(directory, now, now)
      }
      const resolvedSize = manifest.size ?? fileStat.size
      /** 内联短文本，其他格式提供服务端路径，同时保留附件 ID 与大小供历史预览。 */
      const attachment: BridgeTurnAttachment = manifest.format === 'txt'
        ? { id, kind: 'text', name: manifest.name, size: resolvedSize, text: (await readAttachmentFile(path)).toString('utf8') }
        : { id, kind: manifest.format === 'file' ? 'file' : 'image', name: manifest.name, size: resolvedSize, path }
      return { attachment, directory }
    }
    catch { throw new BridgeAttachmentError(404, 'attachment_not_found', 'Attachment is missing or expired') }
  }))
  return {
    attachments: resolved.map(item => item.attachment),
    async markSubmitted() {
      await Promise.all(resolved.map(item => writeFile(join(item.directory, 'submitted'), '', { flag: 'wx', mode: 0o600 })
        .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })))
    },
  }
}

/** 根据附件存储格式与原始扩展名解析安全的浏览器 MIME 类型。 */
function resolveAttachmentContentType(manifest: z.infer<typeof manifestSchema>): string {
  if (manifest.format === 'png') return 'image/png'
  if (manifest.format === 'jpg') return 'image/jpeg'
  if (manifest.format === 'webp') return 'image/webp'
  if (manifest.format === 'txt') return previewMimeByExtension[getBridgeAttachmentExtension(manifest.name)] ?? 'text/plain; charset=utf-8'
  const ext = manifest.extension ?? getBridgeAttachmentExtension(manifest.name)
  return previewMimeByExtension[ext] ?? 'application/octet-stream'
}

/**
 * 在校验归属作用域与受控路径后，以不跟随符号链接的方式打开本地附件供预览或下载。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param id 服务端生成的附件 UUID。
 * @returns 已打开的只读文件句柄及展示元数据。
 */
export async function openBridgeAttachment(stateDir: string, scope: BridgeAttachmentScope, id: string): Promise<OpenedBridgeAttachment> {
  const expectedScope = attachmentScope(scope)
  try {
    if (!attachmentId.test(id)) throw new Error('Invalid attachment ID')
    const directory = join(stateDir, 'attachments', id)
    const info = await lstat(directory)
    if (!info.isDirectory()) throw new Error('Invalid attachment directory')
    const manifest = await readAttachmentManifest(directory)
    if (manifest.scope !== expectedScope) throw new Error('Invalid attachment scope')
    const path = join(directory, attachmentContentName(manifest.format, manifest.extension))
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const fileStat = await handle.stat()
      if (!fileStat.isFile()) throw new Error('Invalid attachment file')
      return {
        name: manifest.name,
        size: fileStat.size,
        contentType: resolveAttachmentContentType(manifest),
        handle,
      }
    }
    catch (error) {
      await handle.close()
      throw error
    }
  }
  catch {
    throw new BridgeAttachmentError(404, 'attachment_not_found', 'Attachment is missing or expired')
  }
}
