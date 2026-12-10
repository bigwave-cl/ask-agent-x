import { getCurrentScope, onScopeDispose, readonly, ref } from 'vue'
import type { VideoThumbnailWorkerRequest, VideoThumbnailWorkerResponse } from '../workers/videoThumbnail.worker'
import { getFilePreviewMime } from './useFilePreview'

/** 视频封面裁切队列的可选配置。 */
export interface VideoThumbnailQueueOptions {
    /** 目标封面宽度（像素），默认 112。 */
    width?: number
    /** 目标封面高度（像素），默认 112。 */
    height?: number
    /** 同时处于活跃状态的最大裁切任务数，默认 3。 */
    maxConcurrency?: number
    /** JPEG 编码质量（0 到 1），默认 0.78。 */
    quality?: number
    /** 单个视频抽帧或 Worker 裁切的超时时间（毫秒），默认 10000。 */
    timeoutMs?: number
    /** 自定义 Worker 创建函数，默认加载内置视频封面裁切 Worker。 */
    createWorker?: () => Worker
    /** 自定义视频抽帧函数，便于测试或在特殊宿主中替换默认实现。 */
    captureFrame?: (file: File, signal: AbortSignal) => Promise<ImageBitmap | null>
}

/** 单次入队请求的可选控制参数。 */
export interface VideoThumbnailEnqueueOptions {
    /** 用于取消本次等待或正在执行的裁切请求。 */
    signal?: AbortSignal
}

/** 共享同一个文件任务的调用方订阅记录。 */
interface TaskSubscriber {
    /** 返回裁切后的封面数据或空值。 */
    resolve: (blob: Blob | null) => void
    /** 解除外部 AbortSignal 监听的清理函数。 */
    cleanupAbort?: () => void
}

/** 队列内部维护的单文件裁切任务。 */
interface QueueTask {
    /** 目标视频文件。 */
    readonly file: File
    /** 控制该任务抽帧与 Worker 执行生命周期的中止控制器。 */
    readonly controller: AbortController
    /** 订阅该文件结果的所有调用方。 */
    readonly subscribers: Set<TaskSubscriber>
    /** 当前任务是否仍在排队中。 */
    queued: boolean
    /** 当前任务是否已经结束。 */
    settled: boolean
}

/** 默认同时活跃的视频裁切任务上限。 */
const defaultMaxConcurrency = 3
/** 默认目标封面尺寸（像素）。 */
const defaultThumbnailSize = 112
/** 默认封面 JPEG 编码质量。 */
const defaultThumbnailQuality = 0.78
/** 默认单任务超时时间（毫秒）。 */
const defaultTaskTimeoutMs = 10_000
/** HTMLVideoElement 拥有当前帧像素数据的最小就绪状态。 */
const haveCurrentDataState = 2

/** 将并发上限归一化为至少为 1 的正整数。 */
function normalizeConcurrency(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return defaultMaxConcurrency
    return Math.max(1, Math.floor(value))
}

/** 将编码质量限制在浏览器可接受的 (0, 1] 区间内。 */
function normalizeQuality(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return defaultThumbnailQuality
    return Math.min(1, Math.max(0.1, value))
}

/** 检查当前运行环境是否具备视频抽帧与 Worker 裁切能力。 */
function supportsBrowserVideoThumbnail(): boolean {
    return typeof Worker !== 'undefined'
      && typeof createImageBitmap === 'function'
      && typeof document !== 'undefined'
      && typeof HTMLVideoElement !== 'undefined'
      && typeof URL.createObjectURL === 'function'
}

/** 在浏览器主线程中从视频文件解码首帧（或 0.1 秒处）并生成 ImageBitmap。 */
async function defaultCaptureVideoFrame(
    file: File,
    signal: AbortSignal,
    timeoutMs: number,
): Promise<ImageBitmap | null> {
    if (signal.aborted || !supportsBrowserVideoThumbnail()) return null

    /** 为缺少 MIME 的本地视频补全解码类型，保持与文件预览一致。 */
    const mime = getFilePreviewMime(file)
    /** 供浏览器解码使用的本地 Blob 源。 */
    const source = mime && mime !== file.type ? file.slice(0, file.size, mime) : file
    /** 仅在本次抽帧期间存活的对象 URL。 */
    const url = URL.createObjectURL(source)
    /** 离屏视频元素用于解码封面帧。 */
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'

    /** 等待视频触发指定事件，并在错误、取消或超时时立即退出。 */
    const waitForEvent = (eventName: 'loadedmetadata' | 'seeked' | 'loadeddata') => new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error('抽帧已取消'))
            return
        }

        const timer = setTimeout(() => {
            cleanup()
            reject(new Error('视频封面抽帧超时'))
        }, timeoutMs)

        const onReady = () => {
            cleanup()
            resolve()
        }
        const onError = () => {
            cleanup()
            reject(new Error('视频无法解码'))
        }
        const onAbort = () => {
            cleanup()
            reject(new Error('抽帧已取消'))
        }
        const cleanup = () => {
            clearTimeout(timer)
            video.removeEventListener(eventName, onReady)
            video.removeEventListener('error', onError)
            signal.removeEventListener('abort', onAbort)
        }

        video.addEventListener(eventName, onReady, { once: true })
        video.addEventListener('error', onError, { once: true })
        signal.addEventListener('abort', onAbort, { once: true })
    })

    try {
        const metadataReady = waitForEvent('loadedmetadata')
        video.src = url
        video.load()
        await metadataReady
        if (signal.aborted) return null

        /** 优先定位到 0.1s 或片长的 1/10，避免部分视频首帧全黑。 */
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
        const targetTime = duration > 0 ? Math.min(0.1, duration / 10) : 0

        if (targetTime > 0 && Math.abs(video.currentTime - targetTime) > 0.001) {
            const seekReady = waitForEvent('seeked')
            video.currentTime = targetTime
            await seekReady
        }
        else if (video.readyState < haveCurrentDataState) {
            await waitForEvent('loadeddata')
        }

        if (signal.aborted) return null
        return await createImageBitmap(video)
    }
    catch {
        return null
    }
    finally {
        video.pause()
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
    }
}

/**
 * 创建异步视频封面裁切队列，使用 Web Worker 池按可配置并发上限执行裁切。
 * @param options 封面尺寸、并发上限与超时等队列配置。
 * @returns 队列入队方法、并发调整入口、释放方法及只读运行状态。
 */
export function useVideoThumbnailQueue(options: VideoThumbnailQueueOptions = {}) {
    /** 目标封面宽度（像素）。 */
    const width = Math.max(1, Math.floor(options.width ?? defaultThumbnailSize))
    /** 目标封面高度（像素）。 */
    const height = Math.max(1, Math.floor(options.height ?? defaultThumbnailSize))
    /** 封面编码质量。 */
    const quality = normalizeQuality(options.quality)
    /** 单任务超时时间（毫秒）。 */
    const timeoutMs = Math.max(500, Math.floor(options.timeoutMs ?? defaultTaskTimeoutMs))
    /** 当前配置的最大活跃裁切任务数。 */
    const maxConcurrency = ref(normalizeConcurrency(options.maxConcurrency))
    /** 当前正在抽帧或裁切中的任务数。 */
    const activeCount = ref(0)
    /** 当前仍在等待调度的排队任务数。 */
    const queuedCount = ref(0)

    /** 排队中的任务列表，按先进先出顺序调度。 */
    const queue: QueueTask[] = []
    /** 正在排队或执行中的同文件任务表，用于合并重复请求。 */
    const inflight = new Map<File, QueueTask>()
    /** 已成功生成的视频封面缓存，避免同文件重复裁切。 */
    const cache = new WeakMap<File, Blob>()
    /** 空闲可复用的 Worker 池。 */
    const idleWorkers: Worker[] = []
    /** 当前正在执行裁切任务的 Worker 集合。 */
    const busyWorkers = new Set<Worker>()
    /** 队列是否已经释放。 */
    let disposed = false
    /** 队列是否因高优先级动画暂停调度新任务。 */
    let paused = false
    /** 发送给 Worker 的请求递增编号。 */
    let sequence = 0

    /** 创建新的视频封面裁切 Worker 实例。 */
    const createWorker = options.createWorker ?? (() => new Worker(
        new URL('../workers/videoThumbnail.worker.ts', import.meta.url),
        { type: 'module' },
    ))

    /** 抽帧实现，默认使用浏览器离屏 video 元素。 */
    const captureFrame = options.captureFrame ?? ((file: File, signal: AbortSignal) => defaultCaptureVideoFrame(file, signal, timeoutMs))

    /** 判断是否具备调用 Worker 裁切的条件。 */
    function isSupported(): boolean {
        if (options.createWorker && options.captureFrame) return true
        return supportsBrowserVideoThumbnail()
    }

    /** 回收超过当前并发上限的多余空闲 Worker。 */
    function trimIdleWorkers(): void {
        while (idleWorkers.length + busyWorkers.size > maxConcurrency.value && idleWorkers.length > 0) {
            idleWorkers.pop()?.terminate()
        }
    }

    /** 获取一个可用 Worker，优先复用空闲池中的实例。 */
    function acquireWorker(): Worker {
        const worker = idleWorkers.pop() ?? createWorker()
        busyWorkers.add(worker)
        return worker
    }

    /** 归还或销毁已完成任务的 Worker。 */
    function releaseWorker(worker: Worker, healthy: boolean): void {
        busyWorkers.delete(worker)
        if (!healthy || disposed || idleWorkers.length + busyWorkers.size >= maxConcurrency.value) {
            worker.terminate()
            return
        }
        idleWorkers.push(worker)
    }

    /** 结束任务并通知所有仍存活的订阅者。 */
    function finishTask(task: QueueTask, blob: Blob | null): void {
        if (task.settled) return
        task.settled = true
        if (inflight.get(task.file) === task) inflight.delete(task.file)
        if (blob) cache.set(task.file, blob)

        for (const subscriber of task.subscribers) {
            subscriber.cleanupAbort?.()
            subscriber.resolve(blob)
        }
        task.subscribers.clear()
    }

    /** 从等待队列中移除指定任务并同步排队计数。 */
    function removeQueuedTask(task: QueueTask): void {
        if (!task.queued) return
        const index = queue.indexOf(task)
        if (index !== -1) queue.splice(index, 1)
        task.queued = false
        queuedCount.value = queue.length
    }

    /** 将视频帧移交给 Worker 完成中心裁切与 JPEG 编码。 */
    function cropInWorker(bitmap: ImageBitmap, signal: AbortSignal): Promise<Blob | null> {
        if (disposed || signal.aborted) {
            bitmap.close()
            return Promise.resolve(null)
        }

        let worker: Worker
        try {
            worker = acquireWorker()
        }
        catch {
            bitmap.close()
            return Promise.resolve(null)
        }

        const id = ++sequence
        return new Promise<Blob | null>(resolve => {
            let settled = false

            const settle = (blob: Blob | null, healthy: boolean) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                worker.onmessage = null
                worker.onerror = null
                worker.onmessageerror = null
                signal.removeEventListener('abort', onAbort)
                releaseWorker(worker, healthy)
                resolve(blob)
            }

            const onAbort = () => settle(null, false)
            const timer = setTimeout(() => settle(null, false), timeoutMs)

            worker.onmessage = (event: MessageEvent<VideoThumbnailWorkerResponse>) => {
                if (event.data.id !== id) return
                settle(event.data.blob ?? null, true)
            }
            worker.onerror = () => settle(null, false)
            worker.onmessageerror = () => settle(null, false)
            signal.addEventListener('abort', onAbort, { once: true })

            try {
                const request: VideoThumbnailWorkerRequest = { id, bitmap, width, height, quality }
                worker.postMessage(request, [bitmap])
            }
            catch {
                bitmap.close()
                settle(null, false)
            }
        })
    }

    /** 按当前并发上限持续从等待队列拉取任务执行。 */
    function pump(): void {
        while (!disposed && !paused && activeCount.value < maxConcurrency.value && queue.length > 0) {
            const task = queue.shift()!
            task.queued = false
            queuedCount.value = queue.length
            if (task.settled || task.controller.signal.aborted) continue

            activeCount.value += 1
            void runTask(task).finally(() => {
                activeCount.value = Math.max(0, activeCount.value - 1)
                trimIdleWorkers()
                pump()
            })
        }
    }

    /** 执行单个视频文件的抽帧与 Worker 裁切流程。 */
    async function runTask(task: QueueTask): Promise<void> {
        let bitmap: ImageBitmap | null = null
        try {
            bitmap = await captureFrame(task.file, task.controller.signal)
            if (!bitmap || disposed || task.controller.signal.aborted) {
                finishTask(task, null)
                return
            }

            const frame = bitmap
            bitmap = null
            const blob = await cropInWorker(frame, task.controller.signal)
            finishTask(task, disposed || task.controller.signal.aborted ? null : blob)
        }
        catch {
            finishTask(task, null)
        }
        finally {
            bitmap?.close()
        }
    }

    /**
     * 将视频文件加入异步封面裁切队列。
     * @param file 需要生成封面的本地视频文件。
     * @param enqueueOptions 可选的取消信号配置。
     * @returns 裁切成功返回 JPEG Blob，不支持、失败或取消时返回 null。
     */
    function enqueue(file: File, enqueueOptions: VideoThumbnailEnqueueOptions = {}): Promise<Blob | null> {
        const { signal } = enqueueOptions
        if (disposed || signal?.aborted || !isSupported()) return Promise.resolve(null)

        const cached = cache.get(file)
        if (cached) return Promise.resolve(cached)

        let task = inflight.get(file)
        if (!task) {
            task = {
                file,
                controller: new AbortController(),
                subscribers: new Set(),
                queued: true,
                settled: false,
            }
            inflight.set(file, task)
            queue.push(task)
            queuedCount.value = queue.length
        }

        const currentTask = task
        return new Promise<Blob | null>(resolve => {
            const subscriber: TaskSubscriber = { resolve }
            if (signal) {
                const onAbort = () => {
                    currentTask.subscribers.delete(subscriber)
                    subscriber.cleanupAbort?.()
                    resolve(null)
                    if (currentTask.subscribers.size === 0 && !currentTask.settled) {
                        removeQueuedTask(currentTask)
                        currentTask.controller.abort()
                        finishTask(currentTask, null)
                    }
                }
                signal.addEventListener('abort', onAbort, { once: true })
                subscriber.cleanupAbort = () => signal.removeEventListener('abort', onAbort)
            }
            currentTask.subscribers.add(subscriber)
            pump()
        })
    }

    /**
     * 运行时更新最大活跃裁切数，调大后立即继续调度排队任务。
     * @param limit 新的活跃并发上限，最小为 1。
     */
    function setMaxConcurrency(limit: number): void {
        maxConcurrency.value = normalizeConcurrency(limit)
        trimIdleWorkers()
        pump()
    }

    /** 暂停调度新的排队任务，在切换动画等高优先级交互期间礼让主线程与解码器。 */
    function pause(): void {
        paused = true
    }

    /** 恢复调度排队中的视频封面裁切任务。 */
    function resume(): void {
        if (!paused) return
        paused = false
        pump()
    }

    /** 取消全部等待与进行中的任务，并终止所有 Worker。 */
    function dispose(): void {
        if (disposed) return
        disposed = true
        paused = false

        for (const task of queue.splice(0)) {
            task.queued = false
            task.controller.abort()
            finishTask(task, null)
        }
        queuedCount.value = 0

        for (const task of Array.from(inflight.values())) {
            task.controller.abort()
            finishTask(task, null)
        }
        inflight.clear()

        for (const worker of idleWorkers.splice(0)) worker.terminate()
        for (const worker of Array.from(busyWorkers)) worker.terminate()
        busyWorkers.clear()
        activeCount.value = 0
    }

    if (getCurrentScope()) onScopeDispose(dispose)

    return {
        enqueue,
        setMaxConcurrency,
        pause,
        resume,
        dispose,
        maxConcurrency: readonly(maxConcurrency),
        activeCount: readonly(activeCount),
        queuedCount: readonly(queuedCount),
    }
}
