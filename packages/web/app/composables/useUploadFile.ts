import { computed, getCurrentScope, onScopeDispose, shallowReadonly, shallowRef, toValue, watch } from 'vue'
import type { MaybeRefOrGetter } from 'vue'

/** 原始附件的准入分类。 */
export type UploadFileKind = 'image' | 'audio' | 'video' | 'file'

/** 数量超限区分草稿总数和类别数量。 */
export type UploadFileRejectionReason = 'type' | 'size' | 'count' | 'categoryCount' | 'duration' | 'fps' | 'metadata'

/** 待上传文件及本地预览。 */
export interface UploadFileEntry {
    /** 文件本次入队的标识。 */
    readonly id: string
    /** 用户选取的原文件名。 */
    readonly name: string
    /** 原始文件，压缩和上传不会替换它。 */
    readonly file: File
    /** 入队时确定的分类。 */
    readonly kind: UploadFileKind
    /** 图片预览地址，移除时由 Hook 释放。 */
    readonly previewUrl?: string
}

/** 文件准入失败项，文案由调用方按场景提供。 */
export interface UploadFileRejection {
    /** 未入队的原始文件。 */
    readonly file: File
    /** 未通过的准入规则。 */
    readonly reason: UploadFileRejectionReason
}

/** 同一类别的原文件大小和队列数量上限。 */
export interface UploadFileLimit {
    /** 当前草稿中此类别的最大文件数。 */
    readonly maxFiles?: number
    /** 此类别单个原始文件的最大字节数。 */
    readonly maxBytes?: number
}

/** 音视频准入规则消费的媒体元数据。 */
export interface UploadFileMediaMetadata {
    /** 文件总时长，单位秒。 */
    durationSeconds?: number
    /** 主视频轨的平均帧率，单位帧每秒。 */
    fps?: number
}

/** 按附件类别配置准入上限。 */
export interface UploadFileLimitsByKind {
    /** 图片上限。 */
    readonly image?: UploadFileLimit
    /** 音频上限。 */
    readonly audio?: UploadFileLimit & {
        /** 最大时长，单位秒。 */
        readonly maxDurationSeconds?: number
    }
    /** 视频上限。 */
    readonly video?: UploadFileLimit & {
        /** 最大时长，单位秒。 */
        readonly maxDurationSeconds?: number
        /** 主视频轨的最大平均帧率。 */
        readonly maxFps?: number
    }
    /** 其他文件上限。 */
    readonly file?: UploadFileLimit
}

/** 当前准入规则。由调用方替换完整配置，已入队附件仍有效。 */
export interface UploadFileConfig {
    /** HTML 文件选择器规则，支持扩展名、MIME 和类型通配。 */
    readonly accept?: string | readonly string[]
    /** 草稿允许添加的最大文件数。 */
    readonly maxFiles?: number
    /** 类别未指定字节上限时的单文件上限，可以按文件类型计算。 */
    readonly maxBytes?: number | ((file: File) => number)
    /** 按类别配置上限，队列同时受总数量上限约束。 */
    readonly limitsByKind?: UploadFileLimitsByKind
}

/** 当前批次中完成分类并等待最终准入的文件。 */
interface UploadFileCandidate {
    /** 用户选择的原始文件。 */
    file: File
    /** 入队时保留的分类。 */
    kind: UploadFileKind
    /** 此类别的最大时长，单位秒。 */
    maxDurationSeconds?: number
    /** 此类别的最大帧率。 */
    maxFps?: number
    /** 已确认的类型、大小或媒体元数据拒收原因。 */
    rejection?: UploadFileRejectionReason
}

/** 上传前的图片压缩参数。 */
interface UploadFileCompressionOptions {
    /** JPEG 和 WebP 编码质量，范围 0 到 1，默认 0.85。 */
    quality?: number
    /** 压缩图像的最长边，单位像素，默认 2048。 */
    maxDimension?: number
    /** 开始压缩的文件大小，单位字节，默认 512 KiB。 */
    threshold?: number
}

/** 文件准入规则和由调用方提供的传输方式。 */
export interface UseUploadFileOptions<Context, Result> {
    /** 调用方持有的只读规则。动态变更通过 ref 或 getter 返回新配置对象。 */
    config?: MaybeRefOrGetter<UploadFileConfig | undefined>
    /** 确定附件类别，默认使用 MIME，没有媒体 MIME 时归为其他文件。 */
    classify?: (file: File) => UploadFileKind
    /** 读取音视频元数据。需校验视频帧率时，由读取器提供主视频轨的平均帧率。 */
    readMediaMetadata?: (file: File, kind: 'audio' | 'video', signal: AbortSignal) => Promise<UploadFileMediaMetadata>
    /** 启用并调整图片压缩，缺省或 false 时关闭。 */
    compression?: false | UploadFileCompressionOptions
    /** 传输一个已准备好的文件，按信号取消等待。 */
    upload: (file: File, context: Context, signal?: AbortSignal) => Promise<Result>
}

/** 支持预览的浏览器常见图片格式。 */
const previewTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
/** 支持在 Canvas 中保持格式编码的图片。 */
const compressionTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
/** 浏览器加载本地媒体元数据的最长等待时间，单位毫秒。 */
const mediaMetadataTimeoutMs = 10_000
/** 缺省时不限制文件类型、数量和单文件大小。 */
const defaultConfig: UploadFileConfig = Object.freeze({})

/** 按媒体 MIME 前缀分类。 */
function classifyByMime(file: File): UploadFileKind {
    /** MIME 主类型及子类型。 */
    const [kind, subtype] = file.type.toLowerCase().split('/')
    return subtype && (kind === 'image' || kind === 'audio' || kind === 'video') ? kind : 'file'
}

/** 读取浏览器支持的媒体时长，并在加载结束或取消时释放资源。 */
async function readBrowserMetadata(file: File, kind: 'audio' | 'video', signal: AbortSignal): Promise<UploadFileMediaMetadata> {
    signal.throwIfAborted()
    /** 独立的媒体元素只加载文件元数据。 */
    const media = document.createElement(kind)
    /** 元数据读取期间使用的本地文件地址。 */
    const url = URL.createObjectURL(file)
    /** 通知当前等待者元数据读取结束。 */
    const pending = Promise.withResolvers<UploadFileMediaMetadata>()
    /** 读取浏览器报告的媒体时长。 */
    const loaded = () => pending.resolve({ durationSeconds: media.duration })
    /** 加载失败时由准入层反馈。 */
    const failed = () => pending.reject(new Error('Media metadata could not be read'))
    /** 取消浏览器元数据读取。 */
    const abort = () => pending.reject(signal.reason)
    /** 浏览器没有发出加载结果时结束等待，让后续批次继续校验。 */
    const timeout = setTimeout(failed, mediaMetadataTimeoutMs)
    try {
        media.preload = 'metadata'
        media.addEventListener('loadedmetadata', loaded, { once: true })
        media.addEventListener('error', failed, { once: true })
        signal.addEventListener('abort', abort, { once: true })
        media.src = url
        return await pending.promise
    }
    finally {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        media.removeEventListener('loadedmetadata', loaded)
        media.removeEventListener('error', failed)
        URL.revokeObjectURL(url)
        media.removeAttribute('src')
        media.load()
    }
}

/** 读取 PNG 的动画声明，或 WebP 的扩展容器动画标记。 */
async function isAnimated(file: File): Promise<boolean> {
    if (file.type === 'image/webp') {
        /** VP8X 容器头位于 RIFF 文件头之后。 */
        const header = new Uint8Array(await file.slice(0, 21).arrayBuffer())
        return header.length === 21 && String.fromCharCode(...header.subarray(12, 16)) === 'VP8X' && Boolean(header[20]! & 0x02)
    }

    if (file.type !== 'image/png') return false
    /** PNG 块按长度逐个跳过，避免解读图片压缩数据。 */
    const bytes = new DataView(await file.arrayBuffer())
    for (let offset = 8; offset + 12 <= bytes.byteLength;) {
        /** PNG 块类型的四字节编码。 */
        const type = bytes.getUint32(offset + 4)
        if (type === 0x6163544c) return true // acTL
        if (type === 0x49444154) return false // IDAT
        offset += bytes.getUint32(offset) + 12
    }
    return false
}

/** 尝试缩放并编码静态图片，保留原文件作为兼容回退。 */
async function compressImage(file: File, options: UploadFileCompressionOptions, signal: AbortSignal): Promise<File> {
    /** 配置缺省值。 */
    const { quality = 0.85, maxDimension = 2048, threshold = 512 * 1024 } = options
    if (file.size < threshold || !compressionTypes.has(file.type) || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return file

    try {
        if (await isAnimated(file)) return file
        signal.throwIfAborted()
        /** 只持有一张解码图，编码完成立即释放。 */
        const bitmap = await createImageBitmap(file)
        try {
            signal.throwIfAborted()
            /** 保持长宽比，只缩小图片。 */
            const scale = Math.min(1, Math.max(1, maxDimension) / Math.max(bitmap.width, bitmap.height))
            /** 保持原始 MIME 编码，浏览器不支持时保留原文件。 */
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(1, Math.round(bitmap.width * scale))
            canvas.height = Math.max(1, Math.round(bitmap.height * scale))
            /** 浏览器无法分配绘图上下文时回退。 */
            const context = canvas.getContext('2d')
            if (!context) return file

            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
            /** Canvas 转码得到的文件内容。 */
            const compressed = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type, quality))
            if (compressed?.type !== file.type || compressed.size >= file.size) return file
            return new File([compressed], file.name, { type: file.type, lastModified: file.lastModified })
        }
        finally { bitmap.close() }
    }
    catch {
        signal.throwIfAborted()
        return file
    }
}

/** 合并选取、粘贴和拖放的草稿文件，发送时按快照上传。 */
export function useUploadFile<Context, Result>(options: UseUploadFileOptions<Context, Result>) {
    /** 供选择器及其他上传 Hook 复用的有效规则。 */
    const config = computed(() => toValue(options.config) ?? defaultConfig)
    /** 文件选择器和队列准入共用的规则。 */
    const rules = computed(() => {
        /** 当前配置的原始选择器规则。 */
        const { accept } = config.value
        return (typeof accept === 'string' ? accept.split(',') : accept ?? [])
            .map(rule => rule.trim().toLowerCase())
            .filter(Boolean)
    })
    /** 供原生文件选择器绑定的 accept 属性。 */
    const accept = computed(() => rules.value.join(','))
    /** 当前活跃的草稿附件。 */
    const entries = shallowRef<readonly UploadFileEntry[]>([])
    /** 在途批次及其文件，移除附件时可以取消对应批次。 */
    const inFlight = new Map<AbortController, readonly UploadFileEntry[]>()
    /** 同一草稿和配置生命周期内共享的准入取消信号。 */
    let admission = new AbortController()
    /** 当前准入生命周期固定的配置。 */
    let admissionConfig = config.value
    /** 进行中的元数据校验及其后续批次。 */
    let pendingAdmission: Promise<readonly UploadFileRejection[]> | undefined
    /** 页面卸载后拒绝再次启动校验。 */
    let disposed = false
    /** 当前队列内单调递增的附件序号。 */
    let nextId = 0

    /** 应用 HTML accept 相同的 MIME 和后缀选择逻辑。 */
    function accepts(file: File, rules: readonly string[]) {
        /** MIME 为空时仍可使用文件扩展名准入。 */
        const type = file.type.toLowerCase()
        /** 文件尾缀匹配时忽略大小写。 */
        const name = file.name.toLowerCase()
        return !rules.length || rules.some(rule => {
            if (rule === '*/*') return true
            if (rule.startsWith('.')) return name.endsWith(rule)
            if (rule.endsWith('/*')) return type.startsWith(rule.slice(0, -1))
            return type === rule
        })
    }

    /** 读取当前候选需要的媒体字段并标记拒收原因。 */
    async function verifyMedia(candidate: UploadFileCandidate, signal: AbortSignal) {
        /** 只校验当前类别配置过的媒体字段。 */
        const { file, kind, maxDurationSeconds, maxFps } = candidate
        if (kind !== 'audio' && kind !== 'video') return
        if (candidate.rejection || (maxDurationSeconds === undefined && maxFps === undefined)) return
        /** 浏览器元数据支持时长，帧率由调用方读取。 */
        const reader = options.readMediaMetadata
        if (!reader && maxFps !== undefined) {
            candidate.rejection = 'metadata'
            return
        }
        try {
            /** 媒体读取结果可以只包含本次规则需要的字段。 */
            const { durationSeconds, fps } = await (reader ?? readBrowserMetadata)(file, kind, signal)
            if (maxDurationSeconds !== undefined && (durationSeconds === undefined || !Number.isFinite(durationSeconds) || durationSeconds < 0)) {
                candidate.rejection = 'metadata'
            }
            else if (maxFps !== undefined && (fps === undefined || !Number.isFinite(fps) || fps <= 0)) {
                candidate.rejection = 'metadata'
            }
            else if (maxDurationSeconds !== undefined && durationSeconds! > maxDurationSeconds) {
                candidate.rejection = 'duration'
            }
            else if (maxFps !== undefined && fps! > maxFps) {
                candidate.rejection = 'fps'
            }
        }
        catch {
            candidate.rejection = 'metadata'
        }
    }

    /** 基于最新队列计算所有类别的剩余名额，并一次提交该批文件。 */
    function commitCandidates(candidates: readonly UploadFileCandidate[], snapshot: UploadFileConfig): readonly UploadFileRejection[] {
        /** 合并草稿当前附件和本次新增附件。 */
        const next = [...entries.value]
        /** 已入队文件的分类计数。 */
        const counts = { image: 0, audio: 0, video: 0, file: 0 }
        for (const { kind } of next) counts[kind]++
        /** 收集拒收项给业务侧反馈。 */
        const rejected: UploadFileRejection[] = []
        for (const { file, kind, rejection } of candidates) {
            if (rejection) {
                rejected.push({ file, reason: rejection })
                continue
            }
            if (next.length >= (snapshot.maxFiles ?? Infinity)) {
                rejected.push({ file, reason: 'count' })
                continue
            }
            if (counts[kind] >= (snapshot.limitsByKind?.[kind]?.maxFiles ?? Infinity)) {
                rejected.push({ file, reason: 'categoryCount' })
                continue
            }
            counts[kind]++
            next.push({
                id: String(++nextId),
                name: file.name,
                file,
                kind,
                previewUrl: previewTypes.has(file.type) && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined,
            })
        }
        if (next.length > entries.value.length) entries.value = next
        return rejected
    }

    /** 添加文件并返回所有拒收项，无需元数据且无在途批次时同步入队。 */
    async function addFiles(files: Iterable<File> | ArrayLike<File>): Promise<readonly UploadFileRejection[]> {
        if (disposed) return []
        /** 本批只使用同一版准入规则，配置替换会使本批失效。 */
        const snapshot = config.value
        adoptConfig(snapshot)
        if (disposed || snapshot !== admissionConfig) return []
        /** 固定本批所属的草稿生命周期。 */
        const { signal } = admission
        /** 固定配置派生的选择器规则。 */
        const acceptRules = rules.value
        /** 在异步验证前固定原始文件、类别与规则。 */
        const candidates = Array.from<File>(files).map((file): UploadFileCandidate => {
            if (!accepts(file, acceptRules)) return { file, kind: 'file', rejection: 'type' }
            /** 由调用方适配业务类别，默认依据 MIME。 */
            const kind = (options.classify ?? classifyByMime)(file)
            /** 有分类字节上限时优先使用分类配置。 */
            const maxBytes = snapshot.limitsByKind?.[kind]?.maxBytes
              ?? (typeof snapshot.maxBytes === 'function' ? snapshot.maxBytes(file) : snapshot.maxBytes ?? Infinity)
            if (!file.size || file.size > maxBytes) return { file, kind, rejection: 'size' }
            return {
                file,
                kind,
                maxDurationSeconds: kind === 'audio' || kind === 'video' ? snapshot.limitsByKind?.[kind]?.maxDurationSeconds : undefined,
                maxFps: kind === 'video' ? snapshot.limitsByKind?.video?.maxFps : undefined,
            }
        })
        if (signal.aborted) return []
        if (!pendingAdmission && !candidates.some(({ maxDurationSeconds, maxFps }) => maxDurationSeconds !== undefined || maxFps !== undefined)) {
            return commitCandidates(candidates, snapshot)
        }

        /** 校验完成后再读取当前队列，避免恢复已移除或发送的附件。 */
        async function verifyAndCommit() {
            for (const candidate of candidates) {
                if (signal.aborted) return []
                await verifyMedia(candidate, signal)
            }
            return signal.aborted ? [] : commitCandidates(candidates, snapshot)
        }

        /** 有异步校验时按添加顺序提交，旧批次异常也能继续处理后续批次。 */
        const batch = (pendingAdmission ?? Promise.resolve()).then(verifyAndCommit, verifyAndCommit)
        pendingAdmission = batch
        /** 作废时立即结束调用方等待，读取器返回后仍须经过生命周期检查。 */
        const cancelled = Promise.withResolvers<readonly UploadFileRejection[]>()
        /** 离开本次草稿或规则版本后不再反馈旧批次。 */
        const cancel = () => cancelled.resolve([])
        signal.addEventListener('abort', cancel, { once: true })
        try {
            return await Promise.race([batch, cancelled.promise])
        }
        finally {
            signal.removeEventListener('abort', cancel)
            if (pendingAdmission === batch) pendingAdmission = undefined
        }
    }

    /** 释放预览，并取消包含该文件的上传。 */
    function release(entry: UploadFileEntry) {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl)
        for (const [controller, snapshot] of inFlight) {
            if (snapshot.includes(entry)) controller.abort()
        }
    }

    /** 移除一个附件。 */
    function remove(id: string) {
        /** 保持附件对象身份一致，避免误取消后续批次。 */
        const entry = entries.value.find(item => item.id === id)
        if (!entry) return
        entries.value = entries.value.filter(item => item !== entry)
        release(entry)
    }

    /** 开始新的准入生命周期并返回待取消的旧生命周期。 */
    function renewAdmission() {
        /** 旧批次可能仍在等待不响应取消的读取器，新批次可以独立开始。 */
        const previousAdmission = admission
        admission = new AbortController()
        pendingAdmission = undefined
        return previousAdmission
    }

    /** 配置切换只作废旧准入，已入队的附件仍属于同一草稿。 */
    function adoptConfig(snapshot: UploadFileConfig) {
        if (admissionConfig === snapshot) return
        admissionConfig = snapshot
        renewAdmission().abort()
    }

    /** 清空草稿，并释放其预览及在途任务。 */
    function clear() {
        /** 在 abort 通知之前使旧队列失效。 */
        const previous = entries.value
        /** 抛弃在途及排队的旧准入。 */
        const previousAdmission = renewAdmission()
        entries.value = []
        previousAdmission.abort()
        previous.forEach(release)
    }

    /** 上传当前草稿的指定快照，上传结果按入参顺序返回。 */
    async function uploadFiles(snapshot: readonly UploadFileEntry[], context: Context, signal?: AbortSignal): Promise<Result[]> {
        /** 固定本批输入，阻止调用者后续修改数组影响发送。 */
        const batch = [...snapshot]
        /** 批次信号同时接受业务取消及队列移除。 */
        const controller = new AbortController()
        /** 转发调用者取消事件，保留原取消原因。 */
        const cancel = () => controller.abort(signal?.reason)
        if (signal?.aborted) cancel()
        if (!batch.every(entry => entries.value.includes(entry))) controller.abort()
        signal?.addEventListener('abort', cancel, { once: true })
        inFlight.set(controller, batch)
        try {
            /** 固定本轮压缩选项。 */
            const compression = options.compression
            /** 按次序上传以限制准备阶段的并发内存。 */
            const results: Result[] = []
            controller.signal.throwIfAborted()
            for (const entry of batch) {
                /** 仅传输替换后的文件，草稿始终保持原状。 */
                const file = compression ? await compressImage(entry.file, compression, controller.signal) : entry.file
                controller.signal.throwIfAborted()
                results.push(await options.upload(file, context, controller.signal))
                controller.signal.throwIfAborted()
            }
            return results
        }
        finally {
            inFlight.delete(controller)
            signal?.removeEventListener('abort', cancel)
        }
    }

    watch(config, adoptConfig, { flush: 'sync' })
    if (getCurrentScope()) {
        onScopeDispose(() => {
            disposed = true
            clear()
        })
    }
    return { config, accept, entries: shallowReadonly(entries), addFiles, remove, clear, uploadFiles }
}
