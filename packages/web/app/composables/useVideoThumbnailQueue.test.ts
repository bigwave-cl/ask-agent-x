import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VideoThumbnailWorkerRequest, VideoThumbnailWorkerResponse } from '../workers/videoThumbnail.worker'
import { useVideoThumbnailQueue } from './useVideoThumbnailQueue'

/** 便于单元测试按需驱动的受控 Promise 包装。 */
interface Deferred<T> {
    /** 供调用方等待的 Promise。 */
    promise: Promise<T>
    /** 主动完成 Promise。 */
    resolve: (value: T) => void
}

/** 模拟的最小 ImageBitmap 对象。 */
interface MockBitmap {
    /** 模拟帧宽度。 */
    width: number
    /** 模拟帧高度。 */
    height: number
    /** 记录是否释放位图。 */
    close: ReturnType<typeof vi.fn>
}

/** 记录发送到 MockWorker 的单次请求。 */
interface DispatchedWorkerJob {
    /** 本次收到的请求体。 */
    request: VideoThumbnailWorkerRequest
    /** 随消息转移的对象列表。 */
    transfer?: Transferable[]
    /** 模拟 Worker 返回成功或错误消息。 */
    respond: (response: Omit<VideoThumbnailWorkerResponse, 'id'>) => void
    /** 模拟 Worker 抛出异常事件。 */
    fail: () => void
}

/** 可在测试中精确控制完成时机与回收状态的模拟 Worker。 */
class MockWorker {
    /** 主线程注册的消息回调。 */
    onmessage: ((event: MessageEvent<VideoThumbnailWorkerResponse>) => void) | null = null
    /** 主线程注册的错误回调。 */
    onerror: ((event: Event) => void) | null = null
    /** 主线程注册的反序列化错误回调。 */
    onmessageerror: ((event: MessageEvent) => void) | null = null
    /** 记录该 Worker 被终止的次数。 */
    readonly terminate = vi.fn(() => {
        this.terminated = true
    })

    /** 该 Worker 是否已被终止。 */
    terminated = false
    /** 每次 postMessage 时向外部测试记录任务句柄。 */
    private readonly onPost: (job: DispatchedWorkerJob) => void

    /** 构造受控模拟 Worker。 */
    constructor(onPost: (job: DispatchedWorkerJob) => void) {
        this.onPost = onPost
    }

    /** 接收主线程发来的裁切请求并暴露手动回包控制。 */
    postMessage(request: VideoThumbnailWorkerRequest, transfer?: Transferable[]): void {
        this.onPost({
            request,
            transfer,
            respond: response => {
                if (this.terminated) return
                this.onmessage?.({ data: { id: request.id, ...response } } as MessageEvent<VideoThumbnailWorkerResponse>)
            },
            fail: () => {
                if (this.terminated) return
                this.onerror?.({} as Event)
            },
        })
    }
}

/** 创建可手动 resolve 的 Promise。 */
function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(innerResolve => {
        resolve = innerResolve
    })
    return { promise, resolve }
}

/** 创建模拟的 ImageBitmap 实例。 */
function createMockBitmap(): MockBitmap {
    return { width: 320, height: 180, close: vi.fn() }
}

/** 创建模拟视频文件。 */
function createVideoFile(name: string): File {
    return new File([name], name, { type: 'video/mp4' })
}

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('useVideoThumbnailQueue', () => {
    it('defaults to 3 active worker crops, queues excess tasks FIFO, and reuses idle workers', async () => {
        /** 记录创建出的全部 Worker 实例。 */
        const createdWorkers: MockWorker[] = []
        /** 记录派发给 Worker 的全部任务。 */
        const jobs: DispatchedWorkerJob[] = []
        /** 使用默认配置创建裁切队列。 */
        const queue = useVideoThumbnailQueue({
            captureFrame: async () => createMockBitmap() as unknown as ImageBitmap,
            createWorker: () => {
                const worker = new MockWorker(job => jobs.push(job))
                createdWorkers.push(worker)
                return worker as unknown as Worker
            },
        })

        expect(queue.maxConcurrency.value).toBe(3)

        /** 一次提交 5 个视频文件，验证 3 个活跃 + 2 个排队。 */
        const files = ['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4', 'e.mp4'].map(createVideoFile)
        const pending = files.map(file => queue.enqueue(file))

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(3)
        })
        expect(queue.activeCount.value).toBe(3)
        expect(queue.queuedCount.value).toBe(2)
        expect(createdWorkers).toHaveLength(3)
        expect(jobs[0]?.transfer).toHaveLength(1)

        /** 完成首个任务后，应立刻调度第 4 个文件并复用空闲 Worker，不再新建。 */
        const blobA = new Blob(['a'], { type: 'image/jpeg' })
        jobs[0]!.respond({ blob: blobA })
        expect(await pending[0]).toBe(blobA)

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(4)
        })
        expect(createdWorkers).toHaveLength(3)
        expect(queue.activeCount.value).toBe(3)
        expect(queue.queuedCount.value).toBe(1)

        /** 依次完成剩余任务。 */
        const blobB = new Blob(['b'], { type: 'image/jpeg' })
        const blobC = new Blob(['c'], { type: 'image/jpeg' })
        const blobD = new Blob(['d'], { type: 'image/jpeg' })
        const blobE = new Blob(['e'], { type: 'image/jpeg' })
        jobs[1]!.respond({ blob: blobB })
        jobs[2]!.respond({ blob: blobC })

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(5)
        })
        jobs[3]!.respond({ blob: blobD })
        jobs[4]!.respond({ blob: blobE })

        expect(await Promise.all(pending)).toEqual([blobA, blobB, blobC, blobD, blobE])
        expect(queue.activeCount.value).toBe(0)
        expect(queue.queuedCount.value).toBe(0)
        expect(createdWorkers).toHaveLength(3)

        /** 再次入队同一个文件时直接命中缓存，不重复派发 Worker。 */
        expect(await queue.enqueue(files[0]!)).toBe(blobA)
        expect(jobs).toHaveLength(5)

        queue.dispose()
        expect(createdWorkers.every(worker => worker.terminate.mock.calls.length === 1)).toBe(true)
    })

    it('supports configuring and dynamically updating maxConcurrency', async () => {
        /** 记录派发给 Worker 的任务。 */
        const jobs: DispatchedWorkerJob[] = []
        /** 初始限制为 1 个活跃裁切。 */
        const queue = useVideoThumbnailQueue({
            maxConcurrency: 1,
            captureFrame: async () => createMockBitmap() as unknown as ImageBitmap,
            createWorker: () => new MockWorker(job => jobs.push(job)) as unknown as Worker,
        })

        expect(queue.maxConcurrency.value).toBe(1)

        const files = ['one.mp4', 'two.mp4', 'three.mp4'].map(createVideoFile)
        const pending = files.map(file => queue.enqueue(file))

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(1)
        })
        expect(queue.activeCount.value).toBe(1)
        expect(queue.queuedCount.value).toBe(2)

        /** 动态调高到 3 后，排队的 2 个任务应立即进入活跃执行。 */
        queue.setMaxConcurrency(3)
        expect(queue.maxConcurrency.value).toBe(3)

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(3)
        })
        expect(queue.activeCount.value).toBe(3)
        expect(queue.queuedCount.value).toBe(0)

        for (const job of jobs) job.respond({ blob: new Blob(['ok'], { type: 'image/jpeg' }) })
        const results = await Promise.all(pending)
        expect(results.every(blob => blob instanceof Blob)).toBe(true)
        queue.dispose()
    })

    it('deduplicates concurrent requests for the same file and honors per-caller AbortSignal', async () => {
        /** 记录抽帧执行次数。 */
        const captureCount = vi.fn()
        /** 控制首个视频的抽帧完成时机。 */
        const frameGate = createDeferred<ImageBitmap | null>()
        /** 记录 Worker 任务。 */
        const jobs: DispatchedWorkerJob[] = []
        const queue = useVideoThumbnailQueue({
            maxConcurrency: 2,
            captureFrame: async () => {
                captureCount()
                return frameGate.promise
            },
            createWorker: () => new MockWorker(job => jobs.push(job)) as unknown as Worker,
        })

        const file = createVideoFile('shared.mp4')
        const firstController = new AbortController()
        const secondController = new AbortController()

        /** 两个订阅者请求同一个视频，仅应触发一次抽帧。 */
        const firstPromise = queue.enqueue(file, { signal: firstController.signal })
        const secondPromise = queue.enqueue(file, { signal: secondController.signal })
        expect(captureCount).toHaveBeenCalledTimes(1)

        /** 取消第一个订阅者时，只有第一个返回 null，第二个仍继续等待结果。 */
        firstController.abort()
        expect(await firstPromise).toBeNull()

        const expectedBlob = new Blob(['shared'], { type: 'image/jpeg' })
        frameGate.resolve(createMockBitmap() as unknown as ImageBitmap)
        await vi.waitFor(() => {
            expect(jobs).toHaveLength(1)
        })
        jobs[0]!.respond({ blob: expectedBlob })

        expect(await secondPromise).toBe(expectedBlob)
        queue.dispose()
    })

    it('cancels queued tasks before execution and resolves in-flight promises on scope disposal', async () => {
        /** 记录创建出的 Worker。 */
        const createdWorkers: MockWorker[] = []
        /** 记录 Worker 任务。 */
        const jobs: DispatchedWorkerJob[] = []
        /** 模拟组件作用域自动释放。 */
        const scope = effectScope()
        const queue = scope.run(() => useVideoThumbnailQueue({
            maxConcurrency: 1,
            captureFrame: async () => createMockBitmap() as unknown as ImageBitmap,
            createWorker: () => {
                const worker = new MockWorker(job => jobs.push(job))
                createdWorkers.push(worker)
                return worker as unknown as Worker
            },
        }))!

        const activeFile = createVideoFile('active.mp4')
        const cancelledFile = createVideoFile('cancelled.mp4')
        const queuedFile = createVideoFile('queued.mp4')
        const cancelController = new AbortController()

        const activePromise = queue.enqueue(activeFile)
        const cancelledPromise = queue.enqueue(cancelledFile, { signal: cancelController.signal })
        const queuedPromise = queue.enqueue(queuedFile)

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(1)
        })

        /** 取消排队中的第二个文件，应立刻返回 null 且减少排队计数。 */
        cancelController.abort()
        expect(await cancelledPromise).toBeNull()
        expect(queue.queuedCount.value).toBe(1)

        /** 销毁作用域时，正在执行和仍在排队的 Promise 都必须立刻返回 null 而非挂起。 */
        scope.stop()
        expect(await activePromise).toBeNull()
        expect(await queuedPromise).toBeNull()
        expect(queue.activeCount.value).toBe(0)
        expect(queue.queuedCount.value).toBe(0)
        expect(createdWorkers[0]?.terminate).toHaveBeenCalledOnce()
        expect(await queue.enqueue(createVideoFile('after-dispose.mp4'))).toBeNull()
    })

    it('recovers from worker errors without stalling subsequent queued videos', async () => {
        /** 记录创建出的 Worker 实例。 */
        const createdWorkers: MockWorker[] = []
        /** 记录 Worker 任务。 */
        const jobs: DispatchedWorkerJob[] = []
        const queue = useVideoThumbnailQueue({
            maxConcurrency: 1,
            captureFrame: async () => createMockBitmap() as unknown as ImageBitmap,
            createWorker: () => {
                const worker = new MockWorker(job => jobs.push(job))
                createdWorkers.push(worker)
                return worker as unknown as Worker
            },
        })

        const badVideo = createVideoFile('broken.mp4')
        const goodVideo = createVideoFile('good.mp4')
        const badPromise = queue.enqueue(badVideo)
        const goodPromise = queue.enqueue(goodVideo)

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(1)
        })
        /** 模拟首个 Worker 异常崩溃，应销毁旧 Worker 并继续调度下一个任务。 */
        jobs[0]!.fail()
        expect(await badPromise).toBeNull()
        expect(createdWorkers[0]?.terminate).toHaveBeenCalledOnce()

        await vi.waitFor(() => {
            expect(jobs).toHaveLength(2)
        })
        expect(createdWorkers).toHaveLength(2)

        const goodBlob = new Blob(['good'], { type: 'image/jpeg' })
        jobs[1]!.respond({ blob: goodBlob })
        expect(await goodPromise).toBe(goodBlob)
        queue.dispose()
    })

    it('pauses dispatching queued tasks during high-priority animations and resumes when idle', async () => {
        const jobs: DispatchedWorkerJob[] = []
        const queue = useVideoThumbnailQueue({
            maxConcurrency: 2,
            captureFrame: async () => createMockBitmap() as unknown as ImageBitmap,
            createWorker: () => new MockWorker(job => jobs.push(job)) as unknown as Worker,
        })

        queue.pause()
        const pending = queue.enqueue(createVideoFile('deferred.mp4'))
        await Promise.resolve()
        expect(jobs).toHaveLength(0)
        expect(queue.activeCount.value).toBe(0)
        expect(queue.queuedCount.value).toBe(1)

        queue.resume()
        await vi.waitFor(() => {
            expect(jobs).toHaveLength(1)
        })
        const expected = new Blob(['ok'], { type: 'image/jpeg' })
        jobs[0]!.respond({ blob: expected })
        expect(await pending).toBe(expected)
        queue.dispose()
    })

    it('returns null safely when running in SSR without browser media APIs', async () => {
        vi.stubGlobal('document', undefined)
        vi.stubGlobal('Worker', undefined)
        const queue = useVideoThumbnailQueue()
        expect(await queue.enqueue(createVideoFile('ssr.mp4'))).toBeNull()
        queue.dispose()
    })
})
