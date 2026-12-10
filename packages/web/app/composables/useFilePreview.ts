import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'

/** 页面可以直接展示的本地媒体类型。 */
type FilePreviewMediaKind = 'image' | 'video' | 'audio'

/** 当前打开的本地媒体及供浏览器加载的地址。 */
export interface FilePreview {
    /** 原始文件。 */
    readonly file: File
    /** 用于选择图片、视频或音频组件的类型。 */
    readonly kind: FilePreviewMediaKind
    /** 随预览关闭、替换和卸载释放的本地对象 URL。 */
    readonly url: string
    /** 当前文件在预览组中的下标，从零开始。 */
    readonly index: number
    /** 预览组内可预览的文件数。 */
    readonly total: number
}

/** 创建预览地址所需的文件和归一化媒体类型。 */
interface PreviewEntry extends Pick<FilePreview, 'file' | 'kind'> {
    /** 浏览器解码时使用的 MIME。 */
    readonly mime: string
}

/** 同一预览事务内的组快照和当前媒体。 */
interface PreviewState {
    /** 按预览顺序排列的媒体条目。 */
    readonly entries: readonly PreviewEntry[]
    /** 当前媒体及其组内位置。 */
    readonly active: FilePreview
}

/** 关闭预览后供调用方读取的空列表。 */
const emptyEntries: readonly PreviewEntry[] = []

/** 系统未标明 MIME 时补全常见媒体的类型。 */
const mediaTypesByExtension = new Map([
    ['apng', 'image/apng'], ['avif', 'image/avif'], ['bmp', 'image/bmp'], ['gif', 'image/gif'],
    ['ico', 'image/x-icon'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'], ['png', 'image/png'],
    ['svg', 'image/svg+xml'], ['webp', 'image/webp'],
    ['m4v', 'video/mp4'], ['mov', 'video/quicktime'], ['mp4', 'video/mp4'], ['mpeg', 'video/mpeg'],
    ['mpg', 'video/mpeg'], ['ogv', 'video/ogg'], ['webm', 'video/webm'],
    ['aac', 'audio/aac'], ['flac', 'audio/flac'], ['m4a', 'audio/mp4'], ['mp3', 'audio/mpeg'],
    ['oga', 'audio/ogg'], ['ogg', 'audio/ogg'], ['opus', 'audio/ogg'], ['wav', 'audio/wav'], ['weba', 'audio/webm'],
])

/** 给原生下载留出读取对象 URL 的时间。 */
const downloadUrlLifetimeMs = 30_000

/** 优先采用文件 MIME，只有缺少明确类型时根据扩展名补全。 */
export function getFilePreviewMime(file: File): string {
    /** 浏览器提供的 MIME 用于保留媒体大类。 */
    const mime = file.type.split(';', 1)[0]?.trim().toLowerCase() || ''
    if (mime && mime !== 'application/octet-stream') return mime
    /** 文件名的最后一段后缀。 */
    const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase()
    return (extension && mediaTypesByExtension.get(extension)) || ''
}

/** 根据 MIME 大类选择预览组件，其他类型走下载。 */
function kindFromMime(mime: string): FilePreviewMediaKind | 'file' {
    /** MIME 大类。 */
    const [kind, subtype] = mime.split('/')
    if (subtype && (kind === 'image' || kind === 'video' || kind === 'audio')) return kind
    return 'file'
}

/** 获取文件对应的预览或下载类型，供调用方展示操作。 */
export function getFilePreviewKind(file: File): FilePreviewMediaKind | 'file' {
    return kindFromMime(getFilePreviewMime(file))
}

/** 提取可预览文件的类型与 MIME，普通文件返回空。 */
function getPreviewEntry(file: File): PreviewEntry | null {
    /** 补全的 MIME 同时用于媒体分类和浏览器解码。 */
    const mime = getFilePreviewMime(file)
    /** 当前文件对应的媒体种类。 */
    const kind = kindFromMime(mime)
    return kind === 'file' ? null : { file, kind, mime }
}

/** 提供本地图片、视频、音频预览状态，以及保留文件名的浏览器下载。 */
export function useFilePreview() {
    /** 一次提交组快照与当前媒体。 */
    const state = shallowRef<PreviewState | null>(null)
    /** 当前打开的媒体，一次只持有一个对象 URL。 */
    const active = computed(() => state.value?.active ?? null)
    /** 可预览媒体列表，组内导航时保持列表引用。 */
    const items = computed<readonly Pick<FilePreview, 'file' | 'kind'>[]>(() => state.value?.entries ?? emptyEntries)
    /** 调用作用域销毁后不再打开媒体或启动下载。 */
    let disposed = false

    /** 关闭当前预览并立即释放本地媒体地址。 */
    function close(): void {
        /** 在通知调用方前记录待释放地址。 */
        const previous = active.value
        state.value = null
        if (previous) URL.revokeObjectURL(previous.url)
    }

    /** 启动原生下载。下载地址独立于预览，关闭播放器后仍可下载。 */
    function download(file: File): boolean {
        if (disposed || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false
        /** 为本次下载创建独立的本地地址。 */
        const url = URL.createObjectURL(file)
        /** 将原始文件名交给浏览器下载。 */
        const link = document.createElement('a')
        link.href = url
        link.download = file.name
        try {
            document.body.append(link)
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), downloadUrlLifetimeMs)
            return true
        }
        catch {
            URL.revokeObjectURL(url)
            return false
        }
        finally { link.remove() }
    }

    /** 打开指定媒体，成功后提交组快照和当前位置。 */
    function show(entries: readonly PreviewEntry[], index: number): boolean {
        if (disposed || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false
        /** 越界或无可预览文件时保留当前状态。 */
        const entry = entries[index]
        if (!entry) return false

        /** 记录旧媒体以复用地址或在切换后释放。 */
        const previous = active.value
        if (state.value?.entries === entries && previous?.index === index) return true
        /** 当前条目的原始文件、媒体类型与解码 MIME。 */
        const { file, kind, mime } = entry
        /** 同一文件在新预览组内仍可复用原地址。 */
        let url = previous?.file === file ? previous.url : undefined
        if (!url) {
            try {
                /** 缺少 MIME 时为新的本地 Blob 补全解码类型。 */
                const source = mime === file.type ? file : file.slice(0, file.size, mime)
                url = URL.createObjectURL(source)
            }
            catch {
                return false
            }
        }

        /** 当前媒体与位置相同且复用地址时沿用已有对象。 */
        const current = previous?.url === url && previous.index === index && previous.total === entries.length
            ? previous
            : { file, kind, url, index, total: entries.length }
        state.value = { active: current, entries }
        if (previous && previous.url !== url) URL.revokeObjectURL(previous.url)
        return true
    }

    /** 打开本地媒体，其他文件交给浏览器下载。 */
    function open(file: File): boolean {
        /** 单文件入口保留普通文件的下载行为。 */
        const entry = getPreviewEntry(file)
        return entry ? show([entry], 0) : download(file)
    }

    /**
     * 按传入顺序打开一组可预览媒体。
     * @param files 用于建立预览组快照的原始文件。
     * @param startFile 指定打开的组内文件，省略时打开首个可预览媒体。
     * @returns 成功打开时返回 true。
     */
    function openGroup(files: readonly File[], startFile?: File): boolean {
        /** 保留可预览项的原有顺序，并缓存解码所需的 MIME。 */
        const entries = files.map(getPreviewEntry).filter(entry => entry !== null)
        /** 按文件对象定位起点，支持组内同名文件。 */
        const index = startFile ? entries.findIndex(entry => entry.file === startFile) : 0
        return show(entries, index)
    }

    /**
     * 跳转到当前组内的指定媒体。
     * @param index 从零开始的组内索引。
     * @returns 跳转成功时返回 true。
     */
    function goTo(index: number): boolean {
        if (!state.value || !Number.isInteger(index)) return false
        return show(state.value.entries, index)
    }

    /**
     * 在当前组内切换到相邻媒体，抵达首尾时停止。
     * @param offset -1 表示上一项，1 表示下一项。
     * @returns 切换成功时返回 true。
     */
    function move(offset: -1 | 1): boolean {
        if (!active.value) return false
        return goTo(active.value.index + offset)
    }

    if (getCurrentScope()) {
        onScopeDispose(() => {
            disposed = true
            close()
        })
    }

    return { active, items, open, openGroup, goTo, move, close, download }
}
