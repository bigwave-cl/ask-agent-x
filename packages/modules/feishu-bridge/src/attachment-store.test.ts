import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { BridgeAttachmentError, openBridgeAttachment, persistLocalBridgeAttachment } from './attachment-store.js'

/** 测试独占的临时状态目录和下载源目录。 */
let stateDir: string
let downloadDir: string

const scope = { chatId: 'oc_chat', projectPath: '/repo/project', threadId: 'thread-1' }

const samples = [
  { name: 'feishu-image-1.png', contentType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex') },
  { name: 'feishu-image-2.jpg', contentType: 'image/jpeg', bytes: Buffer.from('ffd8ffe000104a464946', 'hex') },
  { name: 'feishu-image-3.webp', contentType: 'image/webp', bytes: Buffer.concat([Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ')]) },
  { name: 'error.gif', contentType: 'image/gif', bytes: Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1') },
] as const

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), 'askx-attachment-store-state-'))
  downloadDir = await mkdtemp(join(tmpdir(), 'askx-attachment-store-dl-'))
})

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true })
  await rm(downloadDir, { recursive: true, force: true })
})

test('persistLocalBridgeAttachment 支持 PNG/JPG/WEBP/GIF 落盘、写入 submitted 标记并按作用域校验读取', async () => {
  for (const sample of samples) {
    const localPath = join(downloadDir, sample.name)
    await writeFile(localPath, sample.bytes)

    const saved = await persistLocalBridgeAttachment(stateDir, scope, localPath, sample.name)
    expect(saved.kind).toBe('image')
    expect(saved.name).toBe(sample.name)
    expect(saved.size).toBe(sample.bytes.length)
    expect(saved.path.startsWith(join(stateDir, 'attachments', saved.id))).toBe(true)

    expect(await readFile(saved.path)).toEqual(sample.bytes)
    await expect(lstat(join(stateDir, 'attachments', saved.id, 'submitted'))).resolves.toBeDefined()

    const opened = await openBridgeAttachment(stateDir, scope, saved.id)
    try {
      expect(opened.name).toBe(sample.name)
      expect(opened.contentType).toBe(sample.contentType)
      expect(opened.size).toBe(sample.bytes.length)
      expect(await opened.handle.readFile()).toEqual(sample.bytes)
    }
    finally {
      await opened.handle.close()
    }

    for (const key of ['chatId', 'projectPath', 'threadId'] as const) {
      await expect(openBridgeAttachment(stateDir, { ...scope, [key]: 'mismatch' }, saved.id)).rejects.toMatchObject({
        name: 'BridgeAttachmentError',
        statusCode: 404,
      })
    }
  }
})

test('persistLocalBridgeAttachment 对包含路径分隔符或控制字符的原始文件名进行单段清洗', async () => {
  const localPath = join(downloadDir, 'shot.png')
  await writeFile(localPath, samples[0].bytes)

  const saved = await persistLocalBridgeAttachment(stateDir, scope, localPath, '../../dir/截\u0000图.png')
  expect(saved.name).toBe('.._.._dir_截图.png')
  expect(saved.kind).toBe('image')

  const opened = await openBridgeAttachment(stateDir, scope, saved.id)
  try {
    expect(opened.name).toBe('.._.._dir_截图.png')
  }
  finally {
    await opened.handle.close()
  }

  await expect(openBridgeAttachment(stateDir, scope, '../bad')).rejects.toBeInstanceOf(BridgeAttachmentError)
})
