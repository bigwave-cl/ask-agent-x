import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'

/** 页面预览支持的本地文件类型，普通文件展示文件卡片与下载入口。 */
export type FilePreviewKind = 'image' | 'video' | 'audio' | 'file'

/** 当前打开的本地文件及供浏览器加载的媒体地址。 */
export interface FilePreview {
    /** 原始文件。 */
    readonly file: File
    /** 用于选择图片、视频、音频或普通文件卡片的类型。 */
    readonly kind: FilePreviewKind
    /** 媒体预览使用的本地对象 URL；普通文件无需对象 URL，固定为 null。 */
    readonly url: string | null
    /** 当前文件在预览组中的下标，从零开始。 */
    readonly index: number
    /** 预览组内的文件总数。 */
    readonly total: number
}

/** 建立预览条目所需的文件、类型和归一化 MIME。 */
interface PreviewEntry extends Pick<FilePreview, 'file' | 'kind'> {
    /** 浏览器解码媒体时使用的 MIME。 */
    readonly mime: string
}

/** 同一预览事务内的组快照和当前文件。 */
interface PreviewState {
    /** 按预览顺序排列的文件条目。 */
    readonly entries: readonly PreviewEntry[]
    /** 当前打开的文件及其组内位置。 */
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

/** 根据 MIME 大类选择预览模式，非媒体文件归类为普通文件卡片。 */
function kindFromMime(mime: string): FilePreviewKind {
    /** MIME 大类。 */
    const [kind, subtype] = mime.split('/')
    if (subtype && (kind === 'image' || kind === 'video' || kind === 'audio')) return kind
    return 'file'
}

/** 获取文件对应的预览类型，供调用方展示列表图标与预览视图。 */
export function getFilePreviewKind(file: File): FilePreviewKind {
    return kindFromMime(getFilePreviewMime(file))
}

/** 将原始文件归一化为可进入预览组的条目。 */
function createPreviewEntry(file: File): PreviewEntry {
    /** 补全的 MIME 同时用于媒体分类和浏览器解码。 */
    const mime = getFilePreviewMime(file)
    /** 当前文件对应的预览类型。 */
    const kind = kindFromMime(mime)
    return { file, kind, mime }
}

/** 提供本地图片、视频、音频及普通文件的预览状态，以及保留文件名的浏览器下载。 */
export function useFilePreview() {
    /** 一次提交组快照与当前文件。 */
    const state = shallowRef<PreviewState | null>(null)
    /** 当前打开的文件，媒体类型一次只持有一个对象 URL。 */
    const active = computed(() => state.value?.active ?? null)
    /** 当前预览组内的全部文件列表，组内导航时保持列表引用。 */
    const items = computed<readonly Pick<FilePreview, 'file' | 'kind'>[]>(() => state.value?.entries ?? emptyEntries)
    /** 调用作用域销毁后不再打开预览或启动下载。 */
    let disposed = false

    /** 关闭当前预览并立即释放已创建的本地媒体地址。 */
    function close(): void {
        /** 在通知调用方前记录待释放地址。 */
        const previous = active.value
        state.value = null
        if (previous?.url) URL.revokeObjectURL(previous.url)
    }

    /** 启动原生下载。下载地址独立于预览，关闭预览后仍可下载。 */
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

    /** 打开指定文件，成功后提交组快照和当前位置。 */
    function show(entries: readonly PreviewEntry[], index: number): boolean {
        if (disposed || typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false
        /** 越界或空列表时保留当前状态。 */
        const entry = entries[index]
        if (!entry) return false

        /** 记录旧预览以复用地址或在切换后释放。 */
        const previous = active.value
        if (state.value?.entries === entries && previous?.index === index) return true
        /** 当前条目的原始文件、预览类型与解码 MIME。 */
        const { file, kind, mime } = entry

        /** 普通文件不需要对象 URL，媒体文件复用或按需创建对象 URL。 */
        let url: string | null = null
        if (kind !== 'file') {
            url = previous?.file === file && previous.url ? previous.url : null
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
        }

        /** 当前文件与位置相同且地址未变时沿用已有对象。 */
        const current = previous?.file === file && previous.url === url && previous.index === index && previous.total === entries.length
            ? previous
            : { file, kind, url, index, total: entries.length }
        state.value = { active: current, entries }
        if (previous?.url && previous.url !== url) URL.revokeObjectURL(previous.url)
        return true
    }

    /** 打开单个本地文件预览（包含普通文件卡片预览）。 */
    function open(file: File): boolean {
        return show([createPreviewEntry(file)], 0)
    }

    /**
     * 按传入顺序打开一组本地文件预览（包含图片、视频、音频和普通文件）。
     * @param files 用于建立预览组快照的原始文件。
     * @param startFile 指定打开的组内文件，省略时打开首个文件。
     * @returns 成功打开时返回 true。
     */
    function openGroup(files: readonly File[], startFile?: File): boolean {
        /** 保留全部文件的原有顺序，并缓存解码所需的 MIME。 */
        const entries = files.map(createPreviewEntry)
        /** 按文件对象定位起点，支持组内同名文件。 */
        const index = startFile ? entries.findIndex(entry => entry.file === startFile) : 0
        return show(entries, index)
    }

    /**
     * 跳转到当前组内的指定文件。
     * @param index 从零开始的组内索引。
     * @returns 跳转成功时返回 true。
     */
    function goTo(index: number): boolean {
        if (!state.value || !Number.isInteger(index)) return false
        return show(state.value.entries, index)
    }

    /**
     * 在当前组内切换到相邻文件，抵达首尾时停止。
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
