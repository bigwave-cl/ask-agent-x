import { computed, effectScope, ref, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useUploadFile } from './useUploadFile'
import type { UploadFileConfig } from './useUploadFile'

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe('useUploadFile', () => {
    it('enforces the same rules for chooser, clipboard and drop files', async () => {
        /** 两种准入规则都能进入原文件队列。 */
        const hook = useUploadFile({ config: { accept: '.LOG, image/*', maxFiles: 2, maxBytes: 5 }, upload: vi.fn() })
        /** MIME 为空的原始日志文件。 */
        const log = new File(['abc'], 'test.LOG')
        /** MIME 命中的图片。 */
        const photo = new File(['abc'], 'photo.png', { type: 'image/png' })
        /** 以类数组格式模拟文件选择器的 FileList。 */
        const chosen = { 0: log, length: 1 }
        expect(hook.accept.value).toBe('.log,image/*')
        await expect(hook.addFiles(chosen)).resolves.toEqual([])
        /** 文件过大。 */
        const tooBig = new File(['123456'], 'big.log')
        /** 文件格式不支持。 */
        const unknown = new File(['x'], 'bad.bin')
        /** 队列已满时添加的第三个文件。 */
        const overflow = new File(['x'], 'extra.log')
        await expect(hook.addFiles(new Set([photo, tooBig, unknown, overflow]))).resolves.toEqual([
            { file: tooBig, reason: 'size' },
            { file: unknown, reason: 'type' },
            { file: overflow, reason: 'count' },
        ])
        expect(hook.entries.value.map(entry => entry.file)).toEqual([log, photo])
        hook.clear()
    })

    it('applies category limits independently while preserving the overall count and byte fallback', async () => {
        /** 图片可使用大于全局回退值的字节上限。 */
        const photo = new File(['12345'], 'photo.png', { type: 'image/png' })
        /** 用同一批文件验证分类容量和大小拒收。 */
        const extraPhoto = new File(['x'], 'extra.png', { type: 'image/png' })
        /** 此图片超过分类配置的大小。 */
        const oversizedPhoto = new File(['123456'], 'large.png', { type: 'image/png' })
        /** 音频和普通文件占用各自分类。 */
        const recording = new File(['123'], 'audio.wav', { type: 'audio/wav' })
        /** 普通文件使用按文件计算的字节上限。 */
        const document = new File(['1234'], 'notes.md')
        /** 图片达到分类上限后仍可以添加音频。 */
        const hook = useUploadFile({
            config: {
                maxFiles: 2,
                maxBytes: () => 3,
                limitsByKind: { image: { maxFiles: 1, maxBytes: 5 } },
            },
            upload: vi.fn(),
        })
        /** 没有媒体规则的批次在 Promise 完成之前就能读取附件。 */
        const added = hook.addFiles([photo, extraPhoto, oversizedPhoto, recording, document])
        expect(hook.entries.value.map(({ kind }) => kind)).toEqual(['image', 'audio'])
        await expect(added).resolves.toEqual([
            { file: extraPhoto, reason: 'categoryCount' },
            { file: oversizedPhoto, reason: 'size' },
            { file: document, reason: 'size' },
        ])
        /** 新类别仍受草稿总数量约束。 */
        const extra = new File(['1'], 'extra.md')
        await expect(hook.addFiles([extra])).resolves.toEqual([{ file: extra, reason: 'count' }])
        hook.clear()
    })

    it('validates configured duration and FPS and requires only their metadata', async () => {
        /** 扩展名分类也支持 MIME 为空的原文件。 */
        const exact = new File(['x'], 'exact.mp4')
        /** 超出时长上限的音频无需帧率数据。 */
        const long = new File(['x'], 'long.wav', { type: 'audio/wav' })
        /** 远高于上限的帧率应单独反馈。 */
        const fast = new File(['x'], 'fast.mp4')
        /** 元数据缺失、无效或读取失败均不入队。 */
        const missing = new File(['x'], 'missing.mp4')
        /** 浏览器无法提供有限媒体时长的情况。 */
        const invalid = new File(['x'], 'invalid.mp4')
        /** 元数据适配器读取错误的情况。 */
        const unreadable = new File(['x'], 'unreadable.mp4')
        /** 依次返回媒体边界值以及无效数据。 */
        const reader = vi.fn()
            .mockResolvedValueOnce({ durationSeconds: 20, fps: 30 })
            .mockResolvedValueOnce({ durationSeconds: 10.01 })
            .mockResolvedValueOnce({ durationSeconds: 12, fps: 60 })
            .mockResolvedValueOnce({ durationSeconds: 10 })
            .mockResolvedValueOnce({ durationSeconds: Infinity, fps: 30 })
            .mockRejectedValueOnce(new Error('format'))
        /** 视频同时校验时长和主轨帧率。 */
        const hook = useUploadFile({
            classify: file => file.name.endsWith('.mp4') ? 'video' : 'audio',
            config: { limitsByKind: { audio: { maxDurationSeconds: 10 }, video: { maxDurationSeconds: 20, maxFps: 30 } } },
            readMediaMetadata: reader,
            upload: vi.fn(),
        })
        await expect(hook.addFiles([exact, long, fast, missing, invalid, unreadable])).resolves.toEqual([
            { file: long, reason: 'duration' },
            { file: fast, reason: 'fps' },
            { file: missing, reason: 'metadata' },
            { file: invalid, reason: 'metadata' },
            { file: unreadable, reason: 'metadata' },
        ])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([exact])
        expect(reader).toHaveBeenCalledWith(exact, 'video', expect.any(AbortSignal))
        expect(reader).toHaveBeenCalledWith(long, 'audio', expect.any(AbortSignal))
    })

    it('reads browser duration and releases the media URL without attempting to estimate FPS', async () => {
        /** 记录媒体本地地址的创建与释放。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 释放的地址应对应同一次元数据读取。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 用事件模拟浏览器加载媒体元数据。 */
        const media = Object.assign(new EventTarget(), { duration: 2, removeAttribute: vi.fn(), load: vi.fn() })
        /** 等待时长时应创建对应的浏览器媒体元素。 */
        const createElement = vi.fn(() => media)
        vi.stubGlobal('document', { createElement })
        /** 时长走默认浏览器读取器，帧率必须由注入端提供。 */
        const hook = useUploadFile({ config: { limitsByKind: { audio: { maxDurationSeconds: 2 }, video: { maxFps: 30 } } }, upload: vi.fn() })
        /** 音频大小符合要求且时长等于上限。 */
        const audio = new File(['x'], 'audio.wav', { type: 'audio/wav' })
        /** 视频无法提供帧率。 */
        const video = new File(['x'], 'video.mp4', { type: 'video/mp4' })
        /** 浏览器就绪之前保持队列不变。 */
        const added = hook.addFiles([audio, video])
        await Promise.resolve()
        expect(hook.entries.value).toEqual([])
        media.dispatchEvent(new Event('loadedmetadata'))
        await expect(added).resolves.toEqual([{ file: video, reason: 'metadata' }])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([audio])
        expect(createElement).toHaveBeenCalledExactlyOnceWith('audio')
        expect(revoke).toHaveBeenCalledExactlyOnceWith(create.mock.results[0]?.value)
        expect(media.removeAttribute).toHaveBeenCalledWith('src')
        expect(media.load).toHaveBeenCalledOnce()
    })

    it('releases stalled browser metadata resources and admits the next batch after timeout', async () => {
        vi.useFakeTimers()
        /** 模拟不发出加载完成或错误事件的媒体元素。 */
        const media = Object.assign(new EventTarget(), { removeAttribute: vi.fn(), load: vi.fn() })
        /** 记录媒体监听器的释放。 */
        const removeListener = vi.spyOn(media, 'removeEventListener')
        /** 记录本地读取地址的创建及回收。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 元数据超时后应回收本地文件地址。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        vi.stubGlobal('document', { createElement: () => media })
        /** 音频触发浏览器时长读取，普通文件排在后面。 */
        const hook = useUploadFile({ config: { limitsByKind: { audio: { maxDurationSeconds: 2 } } }, upload: vi.fn() })
        /** 卡在元数据读取的音频。 */
        const audio = new File(['x'], 'stalled.wav', { type: 'audio/wav' })
        /** 等待前一批处理完毕的普通文件。 */
        const next = new File(['x'], 'next.md')
        /** 读取停滞的批次应超时拒收。 */
        const firstBatch = hook.addFiles([audio])
        /** 后续批次仍按到达顺序处理。 */
        const nextBatch = hook.addFiles([next])
        await vi.advanceTimersByTimeAsync(9_999)
        expect(hook.entries.value).toEqual([])
        expect(revoke).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        await expect(firstBatch).resolves.toEqual([{ file: audio, reason: 'metadata' }])
        await expect(nextBatch).resolves.toEqual([])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([next])
        expect(removeListener).toHaveBeenCalledWith('loadedmetadata', expect.any(Function))
        expect(removeListener).toHaveBeenCalledWith('error', expect.any(Function))
        expect(revoke).toHaveBeenCalledExactlyOnceWith(create.mock.results[0]?.value)
        expect(media.removeAttribute).toHaveBeenCalledWith('src')
        expect(media.load).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('commits delayed admissions in order against the latest queue', async () => {
        /** 第一次添加的音频先进入队列，后续音频等待手动释放。 */
        const pending = Promise.withResolvers<{ durationSeconds: number }>()
        /** 首个候选使用立即返回的结果。 */
        const reader = vi.fn()
            .mockResolvedValueOnce({ durationSeconds: 1 })
            .mockReturnValueOnce(pending.promise)
            .mockResolvedValueOnce({ durationSeconds: 1 })
        /** 已发送或移除的附件应立即释放队列名额。 */
        const hook = useUploadFile({
            config: { limitsByKind: { audio: { maxFiles: 1, maxDurationSeconds: 10 } } },
            readMediaMetadata: reader,
            upload: vi.fn(),
        })
        /** 原本占用名额的音频。 */
        const first = new File(['x'], 'first.wav', { type: 'audio/wav' })
        /** 较早添加的候选。 */
        const second = new File(['x'], 'second.wav', { type: 'audio/wav' })
        /** 较晚添加的候选。 */
        const third = new File(['x'], 'third.wav', { type: 'audio/wav' })
        await hook.addFiles([first])
        /** 元数据挂起期间仍可移除现有附件。 */
        const earlier = hook.addFiles([second])
        await Promise.resolve()
        /** 第二次加入同类别的调用排在挂起批次之后。 */
        const later = hook.addFiles([third])
        expect(reader).toHaveBeenCalledTimes(2)
        hook.remove(hook.entries.value[0]!.id)
        expect(hook.entries.value).toEqual([])
        pending.resolve({ durationSeconds: 1 })
        await expect(earlier).resolves.toEqual([])
        await expect(later).resolves.toEqual([{ file: third, reason: 'categoryCount' }])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([second])
    })

    it.each(['clear', 'dispose'] as const)('cancels pending metadata on %s and discards its late results', async action => {
        /** 模拟只能迟到返回的读取器。 */
        const pending = Promise.withResolvers<{ durationSeconds: number }>()
        /** 记录读取器收到的文件及取消信号。 */
        const reader = vi.fn((_file: File, _kind: 'audio' | 'video', _signal: AbortSignal) => pending.promise)
        /** Vue 页面作用域与独立的草稿准入器。 */
        const scope = effectScope()
        /** 清空和卸载都应废弃上一批校验。 */
        const hook = scope.run(() => useUploadFile({
            config: { limitsByKind: { audio: { maxDurationSeconds: 10 } } },
            readMediaMetadata: reader,
            upload: vi.fn(),
        }))!
        /** 校验在生命周期结束之前已启动。 */
        const stale = hook.addFiles([new File(['x'], 'late.wav', { type: 'audio/wav' })])
        await Promise.resolve()
        /** 同一草稿的下一批也应被作废。 */
        const queued = hook.addFiles([new File(['x'], 'queued.wav', { type: 'audio/wav' })])
        if (action === 'clear') hook.clear()
        else scope.stop()
        expect(reader.mock.calls[0]?.[2].aborted).toBe(true)
        /** 新草稿文件可立即继续添加，已卸载的作用域不能再入队。 */
        const next = new File(['x'], 'next.md')
        await hook.addFiles([next])
        pending.resolve({ durationSeconds: 11 })
        await expect(stale).resolves.toEqual([])
        await expect(queued).resolves.toEqual([])
        expect(hook.entries.value.map(({ file }) => file)).toEqual(action === 'clear' ? [next] : [])
        expect(reader).toHaveBeenCalledTimes(1)
        scope.stop()
    })

    it('shares live rules across hooks while keeping their queues independent', async () => {
        /** 页面选择决定当前的附件规则。 */
        const mode = ref<'text' | 'image'>('text')
        /** 选择变化时返回对应的完整配置。 */
        const config = computed<UploadFileConfig>(() => mode.value === 'text'
            ? { accept: '.txt', maxFiles: 1 }
            : { accept: ['image/*'], maxFiles: 2, limitsByKind: { image: { maxBytes: 1 } } })
        /** 首个 Hook 接收由页面选择派生的规则。 */
        const picker = useUploadFile({ config, upload: vi.fn() })
        /** 第二个 Hook 直接共享首个 Hook 的规则。 */
        const drop = useUploadFile({ config: picker.config, upload: vi.fn() })
        /** 在切换配置之前已添加的附件会保留。 */
        const text = new File(['x'], 'note.txt')
        /** 满足新配置的图片。 */
        const image = new File(['x'], 'photo.png', { type: 'image/png' })
        /** 超过新配置分类大小上限的图片。 */
        const oversized = new File(['xx'], 'large.png', { type: 'image/png' })
        expect(picker.accept.value).toBe('.txt')
        expect(drop.accept.value).toBe('.txt')
        await picker.addFiles([text])
        expect(drop.entries.value).toEqual([])
        mode.value = 'image'
        expect(drop.config.value).toBe(picker.config.value)
        expect(picker.accept.value).toBe('image/*')
        expect(drop.accept.value).toBe('image/*')
        expect(picker.entries.value.map(({ file }) => file)).toEqual([text])
        await expect(drop.addFiles([text, oversized, image])).resolves.toEqual([
            { file: text, reason: 'type' },
            { file: oversized, reason: 'size' },
        ])
        await expect(picker.addFiles([image])).resolves.toEqual([])
        expect(picker.entries.value.map(({ file }) => file)).toEqual([text, image])
        expect(drop.entries.value.map(({ file }) => file)).toEqual([image])
        picker.clear()
        drop.clear()
    })

    it('invalidates old admission batches immediately without disrupting an active upload', async () => {
        /** 旧规则限制音频时长，配置切换后可立即添加普通文件。 */
        const config = shallowRef<UploadFileConfig>({ limitsByKind: { audio: { maxDurationSeconds: 10 } } })
        /** 模拟在取消后仍会迟到返回的元数据读取器。 */
        const metadata = Promise.withResolvers<{ durationSeconds: number }>()
        /** 记录元数据校验的取消信号。 */
        const reader = vi.fn((_file: File, _kind: 'audio' | 'video', _signal: AbortSignal) => metadata.promise)
        /** 已开始的上传保持原有快照和信号。 */
        const transport = Promise.withResolvers<string>()
        /** 记录传输是否被配置切换取消。 */
        const upload = vi.fn((_file: File, _context: null, _signal?: AbortSignal) => transport.promise)
        /** 当前队列消费页面拥有的配置。 */
        const hook = useUploadFile({ config: () => config.value, readMediaMetadata: reader, upload })
        /** 配置切换前进入发送快照的文件。 */
        const original = new File(['x'], 'original.md')
        /** 在旧配置下需要读取元数据的音频。 */
        const oldAudio = new File(['x'], 'old.wav', { type: 'audio/wav' })
        /** 排在旧规则批次之后、也需随规则更换作废的附件。 */
        const oldQueued = new File(['x'], 'queued.txt')
        /** 应按新配置即时入队的附件。 */
        const nextFile = new File(['x'], 'next.txt')
        await hook.addFiles([original])
        /** 原文件保持在同一发送快照内。 */
        const snapshot = hook.entries.value
        /** 配置切换期间保持传输挂起。 */
        const sending = hook.uploadFiles(snapshot, null)
        /** 等待旧配置的媒体读取开始。 */
        const old = hook.addFiles([oldAudio])
        await Promise.resolve()
        /** 旧规则下排队等待的第二次准入。 */
        const queued = hook.addFiles([oldQueued])
        expect(hook.entries.value).toBe(snapshot)
        config.value = { accept: '.txt', maxFiles: 2 }
        expect(reader.mock.calls[0]?.[2].aborted).toBe(true)
        expect(upload.mock.calls[0]?.[2]?.aborted).toBe(false)
        expect(hook.entries.value).toBe(snapshot)
        /** 新批次无需等待已取消读取器返回。 */
        const adding = hook.addFiles([nextFile])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([original, nextFile])
        await expect(adding).resolves.toEqual([])
        await expect(old).resolves.toEqual([])
        await expect(queued).resolves.toEqual([])
        metadata.resolve({ durationSeconds: 1 })
        transport.resolve('sent')
        await expect(sending).resolves.toEqual(['sent'])
        expect(hook.entries.value.map(({ file }) => file)).toEqual([original, nextFile])
        await expect(hook.addFiles([oldQueued])).resolves.toEqual([{ file: oldQueued, reason: 'count' }])
    })

    it('preserves the queue on failed transport and retries the original files', async () => {
        /** 传输注入端模拟第一次失败、第二次成功。 */
        const upload = vi.fn<(file: File, context: string) => Promise<string>>()
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce('attachment-1')
        /** 上传失败不应消费原始文件。 */
        const hook = useUploadFile({ upload })
        /** 原文件。 */
        const log = new File(['abc'], 'test.log')
        hook.addFiles([log])
        /** 两次提交使用同一个草稿快照。 */
        const snapshot = hook.entries.value
        await expect(hook.uploadFiles(snapshot, 'thread')).rejects.toThrow('offline')
        expect(hook.entries.value).toBe(snapshot)
        await expect(hook.uploadFiles(snapshot, 'thread')).resolves.toEqual(['attachment-1'])
        expect(upload).toHaveBeenLastCalledWith(log, 'thread', expect.any(AbortSignal))
    })

    it('releases previews and rejects late upload results after scope disposal', async () => {
        /** 记录预览释放。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 让传输在作用域结束后才回传结果。 */
        const pending = Promise.withResolvers<string>()
        /** 模拟没有即时响应 abort 的传输。 */
        const upload = vi.fn((_file: File, _context: string, _signal?: AbortSignal) => pending.promise)
        /** Vue 页面作用域。 */
        const scope = effectScope()
        /** 页面卸载后应释放文件。 */
        const hook = scope.run(() => useUploadFile({ upload }))!
        hook.addFiles([new File(['photo'], 'photo.jpg', { type: 'image/jpeg' })])
        /** 已被页面消费的预览地址。 */
        const preview = hook.entries.value[0]?.previewUrl
        expect(preview).toMatch(/^blob:/)
        /** 进入传输后才卸载页面。 */
        const sending = hook.uploadFiles(hook.entries.value, 'thread')
        scope.stop()
        expect(revoke).toHaveBeenCalledWith(preview)
        expect(upload.mock.calls[0]?.[2]?.aborted).toBe(true)
        pending.resolve('late')
        await expect(sending).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('compresses a static image for transport without replacing the draft', async () => {
        /** 浏览器完成静态图片的解码。 */
        const bitmap = { width: 120, height: 80, close: vi.fn() }
        /** 模拟尺寸变化及编码结果。 */
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({ drawImage: vi.fn() }),
            toBlob: vi.fn((callback: BlobCallback) => callback(new Blob(['x'], { type: 'image/jpeg' }))),
        }
        vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
        vi.stubGlobal('document', { createElement: () => canvas })
        /** 捕获实际送给传输层的文件。 */
        const upload = vi.fn(async (file: File) => ({ size: file.size, name: file.name }))
        /** 图片压缩参数覆盖默认值。 */
        const hook = useUploadFile({ upload, compression: { threshold: 0, maxDimension: 60, quality: 0.65 } })
        /** 原始图片及文件名。 */
        const photo = new File(['original image'], 'photo.jpg', { type: 'image/jpeg' })
        hook.addFiles([photo])
        await expect(hook.uploadFiles(hook.entries.value, null)).resolves.toEqual([{ size: 1, name: 'photo.jpg' }])
        expect([canvas.width, canvas.height]).toEqual([60, 40])
        expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.65)
        expect(bitmap.close).toHaveBeenCalled()
        expect(hook.entries.value[0]?.file).toBe(photo)
        hook.clear()
    })

    it('keeps animated WebP and PNG byte-for-byte', async () => {
        /** 测试动画标记出现在解码之前，压缩器必须跳过。 */
        const createBitmap = vi.fn()
        vi.stubGlobal('createImageBitmap', createBitmap)
        vi.stubGlobal('document', {})
        /** 按容器规范放置动画标记。 */
        const webp = new File(['RIFF0000WEBPVP8X0000', new Uint8Array([2])], 'animated.webp', { type: 'image/webp' })
        /** PNG 动画控制块。 */
        const png = new File(['00000000', new Uint8Array(4), 'acTL0000'], 'animated.png', { type: 'image/png' })
        /** 回显原文件，校验传输的对象身份。 */
        const hook = useUploadFile({ upload: async (file: File) => file, compression: { threshold: 0 } })
        hook.addFiles([webp, png])
        await expect(hook.uploadFiles(hook.entries.value, null)).resolves.toEqual([webp, png])
        expect(createBitmap).not.toHaveBeenCalled()
        hook.clear()
    })
})
