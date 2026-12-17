<script setup lang="ts">
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { getFilePreviewMime, type FilePreviewKind } from '@/composables/useFilePreview'
import { useHorizontalSwipe } from '@/composables/useHorizontalSwipe'
import { formatPreviewFileSize, getPreviewFileFormatLabel, resolvePreviewFileIcon } from '@/lib/filePreviewMeta'
import {
    calculateHorizontalVirtualWindow,
    getThumbnailCenterScrollLeft,
    getThumbnailItemOffsetPx,
    getThumbnailSidePaddingPx,
} from '@/lib/thumbnailVirtualWindow'

/** 全屏文件预览弹层消费的标准文件项（同时支持本地 File 与远端受控 URL）。 */
export interface FilePreviewItem {
    /** 列表项稳定标识。 */
    readonly id: string
    /** 用户可见文件名。 */
    readonly name: string
    /** 归一化后的预览大类。 */
    readonly kind: FilePreviewKind
    /** 文件字节数，可选。 */
    readonly size?: number
    /** 本地原始文件；提供时按需生成并自动回收对象 URL。 */
    readonly file?: File
    /** 服务端可访问的媒体或文件预览地址。 */
    readonly url?: string
    /** 服务端文件下载专用地址；缺省时回退到 url 或本地 file 下载。 */
    readonly downloadUrl?: string
    /** 列表与缩略图条已生成的静态缩略图或视频封面地址。 */
    readonly thumbnailUrl?: string
}

/** 预览弹层与内置音频播放器的可本地化文案集合。 */
export interface FilePreviewLabels {
    /** 无障碍操作提示。 */
    readonly description: string
    /** 顶部下载图标提示。 */
    readonly downloadOriginal: string
    /** 普通文件卡片下载按钮文案。 */
    readonly downloadFile: string
    /** 顶部关闭按钮提示。 */
    readonly close: string
    /** 上一项按钮提示。 */
    readonly prev: string
    /** 下一项按钮提示。 */
    readonly next: string
    /** 底部缩略图轨道标签。 */
    readonly groupLabel: string
    /** 普通文件卡片无障碍标签。 */
    readonly fileCardLabel: string
    /** 媒体加载失败提示。 */
    readonly mediaError: string
    /** 普通文件无法在线预览时的引导说明。 */
    readonly unsupportedFileHint: string
    /** 无可用文件源时的提示文案。 */
    readonly unavailableFileHint: string
    /** 音频播放按钮无障碍标签。 */
    readonly audioPlay: string
    /** 音频暂停按钮无障碍标签。 */
    readonly audioPause: string
    /** 音频进度滑块无障碍标签。 */
    readonly audioSeek: string
    /** 音频无法播放提示。 */
    readonly audioError: string
}

/** 供公开 Demo 与未传自定义文案时使用的默认中文文案。 */
const defaultLabels: FilePreviewLabels = {
    description: '使用左右方向键或左右滑动切换文件，按 Escape 关闭预览。',
    downloadOriginal: '下载原文件',
    downloadFile: '下载文件',
    close: '关闭预览',
    prev: '上一个文件',
    next: '下一个文件',
    groupLabel: '组内文件',
    fileCardLabel: '文件预览卡片',
    mediaError: '浏览器无法预览此文件。',
    unsupportedFileHint: '暂不支持在线预览此格式，请下载后查看。',
    unavailableFileHint: '该历史附件仅保留了文件名记录，暂不支持在线查看或下载。',
    audioPlay: '播放音频',
    audioPause: '暂停音频',
    audioSeek: '音频进度',
    audioError: '此音频无法播放。',
}

/** 原生下载保留临时对象 URL 的时间（毫秒）。 */
const downloadUrlLifetimeMs = 30_000
/** 三槽位轨道中相邻滑块间距（像素），对应 Swiper spaceBetween。 */
const previewSlideGap = 24
/** 底部缩略图固定布局宽高（像素，对应 `size-14`）。 */
const thumbnailSizePx = 56
/** 相邻底部缩略图固定间距（像素，对应 `gap-3`）。 */
const thumbnailGapPx = 12
/** 底部缩略图固定布局宽度与间距之和（56 + 12），纯 transform 缩放避免重排。 */
const thumbnailStepPx = thumbnailSizePx + thumbnailGapPx
/** 底部虚拟列表在滚动视口尚未测量完成时使用的回退视口宽度（像素）。 */
const defaultVirtualViewportWidthPx = 1024
/** 底部虚拟列表开启时视口两侧默认额外预渲染的缓冲项数量。 */
const defaultThumbnailOverscan = 6
/** 切页动画结束后等待浏览器空闲前的最小静置防抖时长（毫秒）。 */
const heavyMediaIdleDelayMs = 100
/** 主舞台滑行与底部缩略图导航共享的统一动画时长（毫秒）。 */
const previewTransitionDurationMs = 300
/** 暗色预览画布上的浮动控制按钮语义样式（严格使用恒定暗色 PG DS auth/white token，不受浅色页面影响）。 */
const previewControlClass = 'border border-ds-auth-border bg-ds-auth-surface text-ds-auth-text hover:border-ds-text-white/30 hover:bg-ds-text-white/12 hover:text-ds-auth-text'

const props = withDefaults(defineProps<{
    /** 是否打开全屏预览弹层。 */
    open: boolean
    /** 当前预览组内的全部文件项。 */
    items: readonly FilePreviewItem[]
    /** 当前激活项下标。 */
    index: number
    /** 可选的本地化文案覆盖。 */
    labels?: Partial<FilePreviewLabels>
    /** 是否开启底部缩略图导航虚拟列表，大数量文件组可开启以控制 DOM 节点数。 */
    virtualThumbnail?: boolean
    /** 开启底部虚拟列表时，视口两侧额外预渲染的缓冲条目数。 */
    thumbnailOverscan?: number
}>(), {
    virtualThumbnail: false,
    thumbnailOverscan: defaultThumbnailOverscan,
})

const emit = defineEmits<{
    /** 请求更新打开状态。 */
    'update:open': [value: boolean]
    /** 请求更新当前激活项下标。 */
    'update:index': [value: number]
    /** 下载失败时通知调用方提示错误。 */
    'download-error': [item: FilePreviewItem]
    /** 拖拽或滑行动画状态变化时通知调用方暂停/恢复后台重任务。 */
    'animating-change': [animating: boolean]
    /** 弹层关闭完成后的焦点恢复事件。 */
    'close-auto-focus': [event: Event]
}>()

/** 合并后的完整文案集合。 */
const resolvedLabels = computed<FilePreviewLabels>(() => ({ ...defaultLabels, ...props.labels }))
/** 音频播放器所需文案映射。 */
const audioLabels = computed(() => ({
    play: resolvedLabels.value.audioPlay,
    pause: resolvedLabels.value.audioPause,
    seek: resolvedLabels.value.audioSeek,
    error: resolvedLabels.value.audioError,
}))
/** 缩略图轨道的可滚动视口。 */
const thumbnailStrip = useTemplateRef<InstanceType<typeof ScrollArea>>('thumbnailStrip')
/** 全屏预览主舞台视口，用于测量滑行步长。 */
const previewStageViewport = useTemplateRef<HTMLElement>('previewStageViewport')
/** 当前激活的文件项。 */
const activeItem = computed(() => props.open ? (props.items[props.index] ?? null) : null)
/** 当前媒体项是否加载失败。 */
const mediaError = ref(false)
/** 点击底部缩略图跨多张跳转时，在滑行动画完成前暂存的目标索引。 */
const pendingTargetIndex = ref<number | null>(null)
/** 当前页重媒体（视频/音频）是否已完成动画并在浏览器空闲时获准挂载加载。 */
const isHeavyMediaReady = ref(false)
/** 当前本地 File 媒体项对应的独占对象 URL（仅在需要时创建并随切换释放）。 */
const activeObjectUrl = ref<string | null>(null)
/** 空闲加载防抖计时器句柄。 */
let heavyMediaDelayTimer: ReturnType<typeof setTimeout> | undefined
/** 浏览器 requestIdleCallback 句柄。 */
let heavyMediaIdleHandle: number | undefined
/** 底部缩略图平滑居中滚动的 requestAnimationFrame 句柄。 */
let thumbnailScrollRafId: number | undefined

/** 当前激活项可直接给浏览器加载的媒体地址。 */
const activeMediaUrl = computed<string | null>(() => {
    const item = activeItem.value
    if (!item || item.kind === 'file') return null
    if (item.url) return item.url
    return activeObjectUrl.value
})

/** 当前激活项是否具备可下载来源。 */
const canDownloadActive = computed(() => {
    const item = activeItem.value
    return Boolean(item && (item.file || item.downloadUrl || item.url))
})

/** 底部导航条当前应高亮居中的索引：点击缩略图或左右滑动触发动画时立即同步目标索引。 */
const activeThumbnailIndex = computed(() => {
    if (!activeItem.value) return -1
    if (pendingTargetIndex.value !== null) return pendingTargetIndex.value
    const swipeDirection = previewSwipe.pendingDirection.value
    if (swipeDirection !== null) {
        return Math.min(props.items.length - 1, Math.max(0, props.index + swipeDirection))
    }
    return props.index
})
/** 底部虚拟缩略图条当前记录的水平滚动偏移量（像素）。 */
const virtualScrollLeft = ref(0)
/** 底部虚拟缩略图条已测量的实际滚动视口宽度（像素）。 */
const virtualViewportWidth = ref(0)

/**
 * 获取视口尚未完成 DOM 测量前用于虚拟窗口估算的回退宽度（像素）。
 * @returns 有效视口估算宽度（像素）。
 */
function resolveFallbackViewportWidth(): number {
    if (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0) {
        return window.innerWidth
    }
    return defaultVirtualViewportWidthPx
}

/** 供底部虚拟窗口使用的有效视口宽度（优先真实测量值，未就绪时使用回退宽度）。 */
const resolvedVirtualViewportWidth = computed(() => (
    virtualViewportWidth.value > 0 ? virtualViewportWidth.value : resolveFallbackViewportWidth()
))
/** 开启虚拟列表时底部轨道首尾对称留白宽度（像素）。 */
const virtualSidePaddingPx = computed(() => (
    getThumbnailSidePaddingPx(resolvedVirtualViewportWidth.value, thumbnailSizePx)
))
/** 底部虚拟列表当前的可见窗口与总轨道宽度结果。 */
const virtualWindow = computed(() => calculateHorizontalVirtualWindow({
    totalCount: props.items.length,
    itemSizePx: thumbnailSizePx,
    gapPx: thumbnailGapPx,
    sidePaddingPx: virtualSidePaddingPx.value,
    scrollLeft: virtualScrollLeft.value,
    viewportWidth: resolvedVirtualViewportWidth.value,
    overscan: props.thumbnailOverscan,
}))
/** 虚拟窗口起始下标（原始值独立派生，避免滚动像素未跨条目时重建列表）。 */
const virtualStartIndex = computed(() => virtualWindow.value.startIndex)
/** 虚拟窗口结束下标（原始值独立派生，避免滚动像素未跨条目时重建列表）。 */
const virtualEndIndex = computed(() => virtualWindow.value.endIndex)
/** 虚拟模式下轨道容器的显式总宽度样式，确保 ScrollArea 滚动条比例与范围准确。 */
const virtualTrackStyle = computed(() => (
    props.virtualThumbnail ? { width: `${virtualWindow.value.totalWidthPx}px` } : undefined
))
/** 虚拟模式下当前激活项若落在窗口外，需要固定保留在 DOM 中的下标（未越界时为 -1）。 */
const pinnedActiveThumbnailIndex = computed(() => {
    if (!props.virtualThumbnail) return -1
    const active = activeThumbnailIndex.value
    if (active < 0 || active >= props.items.length) return -1
    return active < virtualStartIndex.value || active > virtualEndIndex.value ? active : -1
})

/** 底部缩略图轨道单项渲染描述。 */
interface RenderedThumbnailEntry {
    /** 在完整文件列表中的真实下标。 */
    readonly index: number
    /** 对应的文件预览条目。 */
    readonly item: FilePreviewItem
    /** 虚拟模式下相对轨道左边界的水平位移（像素）。 */
    readonly offsetPx: number
}

/** 实际挂载到底部缩略图轨道的条目集合（关闭虚拟列表时全量渲染，开启时仅渲染窗口内节点）。 */
const renderedThumbnails = computed<RenderedThumbnailEntry[]>(() => {
    if (!props.virtualThumbnail) {
        return props.items.map((item, index) => ({
            index,
            item,
            offsetPx: 0,
        }))
    }
    if (!props.items.length || virtualEndIndex.value < virtualStartIndex.value) return []

    const sidePadding = virtualSidePaddingPx.value
    const pinned = pinnedActiveThumbnailIndex.value
    const entries: RenderedThumbnailEntry[] = []

    if (pinned >= 0 && pinned < virtualStartIndex.value) {
        const pinnedItem = props.items[pinned]
        if (pinnedItem) {
            entries.push({
                index: pinned,
                item: pinnedItem,
                offsetPx: getThumbnailItemOffsetPx(pinned, thumbnailStepPx, sidePadding),
            })
        }
    }

    for (let i = virtualStartIndex.value; i <= virtualEndIndex.value; i += 1) {
        const item = props.items[i]
        if (!item) continue
        entries.push({
            index: i,
            item,
            offsetPx: getThumbnailItemOffsetPx(i, thumbnailStepPx, sidePadding),
        })
    }

    if (pinned > virtualEndIndex.value) {
        const pinnedItem = props.items[pinned]
        if (pinnedItem) {
            entries.push({
                index: pinned,
                item: pinnedItem,
                offsetPx: getThumbnailItemOffsetPx(pinned, thumbnailStepPx, sidePadding),
            })
        }
    }

    return entries
})

/** 全屏预览区的触屏/鼠标拖拽与触控板左右滑动手势控制。 */
const previewSwipe = useHorizontalSwipe({
    enabled: () => props.open && props.items.length > 1,
    canMovePrev: () => props.index > 0,
    canMoveNext: () => props.index < props.items.length - 1,
    getViewportWidth: () => previewStageViewport.value?.clientWidth ?? 0,
    slideGap: previewSlideGap,
    transitionDurationMs: previewTransitionDurationMs,
    onSwipe: direction => {
        const target = pendingTargetIndex.value
        pendingTargetIndex.value = null
        if (target !== null && target >= 0 && target < props.items.length) {
            emit('update:index', target)
            return
        }
        const nextIndex = props.index + direction
        if (nextIndex >= 0 && nextIndex < props.items.length) emit('update:index', nextIndex)
    },
})

/** Swiper Virtual 风格的三槽位可见滑块（上一项 / 当前项 / 下一项），跨页跳转时临时装载目标页以保持平滑滑入。 */
const visibleSlides = computed(() => {
    const current = activeItem.value
    if (!current) return []
    const slides: {
        /** 组内真实索引，用作 DOM 稳定 key 以避免归位闪烁。 */
        readonly index: number
        /** 相对当前项的槽位偏移：-1 左槽、0 中槽、1 右槽。 */
        readonly offset: -1 | 0 | 1
        /** 当前槽位对应的文件项。 */
        readonly item: FilePreviewItem
        /** 当前槽位可渲染的图片或媒体地址。 */
        readonly mediaUrl: string | null
    }[] = []

    const target = pendingTargetIndex.value
    const prevIndex = target !== null && target < props.index ? target : props.index - 1
    const nextIndex = target !== null && target > props.index ? target : props.index + 1

    const prevItem = props.items[prevIndex]
    if (prevItem) {
        slides.push({
            index: prevIndex,
            offset: -1,
            item: prevItem,
            mediaUrl: prevItem.thumbnailUrl ?? (prevItem.kind === 'image' ? (prevItem.url ?? null) : null),
        })
    }

    slides.push({
        index: props.index,
        offset: 0,
        item: current,
        mediaUrl: activeMediaUrl.value ?? current.thumbnailUrl ?? null,
    })

    const nextItem = props.items[nextIndex]
    if (nextItem) {
        slides.push({
            index: nextIndex,
            offset: 1,
            item: nextItem,
            mediaUrl: nextItem.thumbnailUrl ?? (nextItem.kind === 'image' ? (nextItem.url ?? null) : null),
        })
    }
    return slides
})

/** 释放当前激活本地媒体文件的对象 URL。 */
function revokeActiveObjectUrl(): void {
    if (!activeObjectUrl.value) return
    URL.revokeObjectURL(activeObjectUrl.value)
    activeObjectUrl.value = null
}

/** 取消尚未执行的重媒体空闲加载任务，防止连续切换时加载中间项。 */
function cancelHeavyMediaHydration(): void {
    if (heavyMediaDelayTimer !== undefined) {
        clearTimeout(heavyMediaDelayTimer)
        heavyMediaDelayTimer = undefined
    }
    if (heavyMediaIdleHandle !== undefined && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(heavyMediaIdleHandle)
        heavyMediaIdleHandle = undefined
    }
}

/** 仅在切换动画彻底结束且浏览器空闲时挂载视频/音频播放器，优先保障动画帧率。 */
function scheduleHeavyMediaHydration(): void {
    cancelHeavyMediaHydration()
    const current = activeItem.value
    if (!current || previewSwipe.isDragging.value || previewSwipe.isAnimating.value) {
        isHeavyMediaReady.value = false
        return
    }
    if (current.kind !== 'video' && current.kind !== 'audio') {
        isHeavyMediaReady.value = true
        return
    }

    const expectedIndex = props.index
    const expectedId = current.id
    heavyMediaDelayTimer = setTimeout(() => {
        heavyMediaDelayTimer = undefined
        const commitIfStillIdle = () => {
            heavyMediaIdleHandle = undefined
            if (previewSwipe.isDragging.value || previewSwipe.isAnimating.value) return
            if (props.index !== expectedIndex || activeItem.value?.id !== expectedId) return
            isHeavyMediaReady.value = true
        }

        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
            heavyMediaIdleHandle = window.requestIdleCallback(commitIfStillIdle, { timeout: 240 })
        }
        else {
            heavyMediaDelayTimer = setTimeout(commitIfStillIdle, 16)
        }
    }, heavyMediaIdleDelayMs)
}

/** 计算三槽位轨道内每个滑块的水平偏移样式。 */
function getSlidePositionStyle(offset: -1 | 0 | 1): Record<string, string> {
    if (offset === -1) return { transform: `translate3d(calc(-100% - ${previewSlideGap}px), 0, 0)` }
    if (offset === 1) return { transform: `translate3d(calc(100% + ${previewSlideGap}px), 0, 0)` }
    return { transform: 'translate3d(0, 0, 0)' }
}

/** 沿指定方向平滑切换到相邻文件，并让底部缩略图条同步启动过渡。 */
function stepPreview(direction: -1 | 1): boolean {
    if (!activeItem.value) return false
    const target = props.index + direction
    if (target < 0 || target >= props.items.length) return false
    pendingTargetIndex.value = target
    if (!previewSwipe.swipeTo(direction)) {
        pendingTargetIndex.value = null
        return false
    }
    return true
}

/** 从底部缩略图跳转：无论相邻或跨多张，均按方向通过主舞台平滑滑入目标页。 */
function jumpToPreview(targetIndex: number): void {
    if (!activeItem.value || targetIndex < 0 || targetIndex >= props.items.length) return
    if (targetIndex === activeThumbnailIndex.value) return
    if (targetIndex === props.index) {
        pendingTargetIndex.value = null
        previewSwipe.reset()
        return
    }
    const direction: -1 | 1 = targetIndex > props.index ? 1 : -1
    pendingTargetIndex.value = targetIndex
    if (!previewSwipe.swipeTo(direction)) {
        pendingTargetIndex.value = null
        emit('update:index', targetIndex)
    }
}

/** 切换组内文件，视频和进度滑块继续使用原生方向键操作。 */
function handlePreviewKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.target instanceof Element && event.target.closest('video, input[type="range"]')) return

    if (stepPreview(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault()
}

/** 只展示当前媒体地址对应的加载错误。 */
function showMediaError(event: Event): void {
    const media = event.currentTarget as HTMLImageElement | HTMLVideoElement
    if (media.src === activeMediaUrl.value) mediaError.value = true
}

/** 触发本地 File 或远端附件下载。 */
function downloadItem(item: FilePreviewItem): void {
    if (typeof document === 'undefined') {
        emit('download-error', item)
        return
    }
    if (item.file) {
        if (typeof URL.createObjectURL !== 'function') {
            emit('download-error', item)
            return
        }
        const url = URL.createObjectURL(item.file)
        const link = document.createElement('a')
        link.href = url
        link.download = item.name
        try {
            document.body.append(link)
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), downloadUrlLifetimeMs)
        }
        catch {
            URL.revokeObjectURL(url)
            emit('download-error', item)
        }
        finally {
            link.remove()
        }
        return
    }

    const href = item.downloadUrl || item.url
    if (!href) {
        emit('download-error', item)
        return
    }
    const link = document.createElement('a')
    link.href = href
    link.download = item.name
    try {
        document.body.append(link)
        link.click()
    }
    catch {
        emit('download-error', item)
    }
    finally {
        link.remove()
    }
}

/** 计算与 CSS `cubic-bezier(0.22, 1, 0.36, 1)` 一致的三次贝塞尔缓动进度。 */
function evaluateSwipeEase(progress: number): number {
    if (progress <= 0) return 0
    if (progress >= 1) return 1

    const x1 = 0.22
    const y1 = 1
    const x2 = 0.36
    const y2 = 1

    const sampleX = (u: number) => {
        const inv = 1 - u
        return 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u
    }
    const sampleY = (u: number) => {
        const inv = 1 - u
        return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u
    }

    let low = 0
    let high = 1
    let mid = progress
    for (let step = 0; step < 12; step += 1) {
        mid = (low + high) / 2
        const x = sampleX(mid)
        if (Math.abs(x - progress) < 1e-4) break
        if (x < progress) low = mid
        else high = mid
    }
    return sampleY(mid)
}

/** 取消尚未结束的底部缩略图滚动补间帧。 */
function cancelThumbnailScrollAnimation(): void {
    if (thumbnailScrollRafId !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(thumbnailScrollRafId)
    }
    thumbnailScrollRafId = undefined
}

/** 关闭弹层时清理瞬态动画与空闲加载任务。 */
function handleOpenUpdate(opened: boolean): void {
    if (!opened) {
        cancelHeavyMediaHydration()
        cancelThumbnailScrollAnimation()
        isHeavyMediaReady.value = false
        pendingTargetIndex.value = null
        previewSwipe.reset()
        emit('animating-change', false)
    }
    emit('update:open', opened)
}

/** 将选中的缩略图在轨道中水平居中，切换时采用与主舞台一致的时长与三次贝塞尔缓动曲线。 */
function centerThumbnail(animate: boolean): void {
    cancelThumbnailScrollAnimation()
    const index = activeThumbnailIndex.value
    const viewport = thumbnailStrip.value?.getViewportElement()
    if (!viewport || index < 0) return

    let leftPadding = 0
    let viewportWidth = viewport.clientWidth
    if (props.virtualThumbnail) {
        if (viewport.clientWidth > 0 && viewport.clientWidth !== virtualViewportWidth.value) {
            virtualViewportWidth.value = viewport.clientWidth
            void nextTick(() => {
                if (thumbnailScrollRafId === undefined && props.open && props.virtualThumbnail) {
                    centerThumbnail(false)
                }
            })
        }
        viewportWidth = viewport.clientWidth > 0 ? viewport.clientWidth : resolvedVirtualViewportWidth.value
        leftPadding = getThumbnailSidePaddingPx(viewportWidth, thumbnailSizePx)
    }
    else {
        const track = viewport.querySelector<HTMLElement>('[role="group"]')
        leftPadding = track ? Number.parseFloat(getComputedStyle(track).paddingLeft) || 0 : 0
    }

    const targetLeft = getThumbnailCenterScrollLeft(
        index,
        thumbnailSizePx,
        thumbnailGapPx,
        leftPadding,
        viewportWidth,
    )
    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const startLeft = viewport.scrollLeft
    const distance = targetLeft - startLeft
    if (!animate || reducedMotion || previewTransitionDurationMs <= 0 || typeof requestAnimationFrame !== 'function' || Math.abs(distance) < 0.5) {
        viewport.scrollLeft = targetLeft
        if (props.virtualThumbnail) virtualScrollLeft.value = targetLeft
        return
    }

    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const tick = (now: number) => {
        const elapsed = Math.max(0, now - startTime)
        const progress = Math.min(1, elapsed / previewTransitionDurationMs)
        const nextLeft = startLeft + distance * evaluateSwipeEase(progress)
        viewport.scrollLeft = nextLeft
        if (props.virtualThumbnail) virtualScrollLeft.value = nextLeft
        if (progress < 1) {
            thumbnailScrollRafId = requestAnimationFrame(tick)
        }
        else {
            thumbnailScrollRafId = undefined
        }
    }
    thumbnailScrollRafId = requestAnimationFrame(tick)
}

watch([() => props.open, () => props.virtualThumbnail], ([opened, virtual], [prevOpened, prevVirtual]) => {
    if (!opened) {
        virtualViewportWidth.value = 0
        return
    }
    if (!virtual || !props.items.length) return
    if (prevOpened === true && prevVirtual === true) return

    const anchorIndex = activeThumbnailIndex.value >= 0 ? activeThumbnailIndex.value : props.index
    const clampedIndex = Math.min(props.items.length - 1, Math.max(0, anchorIndex))
    const fallbackWidth = resolvedVirtualViewportWidth.value
    const sidePadding = getThumbnailSidePaddingPx(fallbackWidth, thumbnailSizePx)
    virtualScrollLeft.value = getThumbnailCenterScrollLeft(
        clampedIndex,
        thumbnailSizePx,
        thumbnailGapPx,
        sidePadding,
        fallbackWidth,
    )
}, { immediate: true, flush: 'sync' })

watch(activeItem, current => {
    revokeActiveObjectUrl()
    mediaError.value = false
    pendingTargetIndex.value = null
    isHeavyMediaReady.value = false
    previewSwipe.reset()

    if (current && current.kind !== 'file' && !current.url && current.file && typeof URL.createObjectURL === 'function') {
        try {
            const mime = getFilePreviewMime(current.file)
            const source = mime && mime !== current.file.type
                ? current.file.slice(0, current.file.size, mime)
                : current.file
            activeObjectUrl.value = URL.createObjectURL(source)
        }
        catch {
            mediaError.value = true
        }
    }
    scheduleHeavyMediaHydration()
}, { immediate: true, flush: 'sync' })

watch([thumbnailStrip, activeThumbnailIndex], ([strip, index], [prevStrip, prevIndex]) => {
    if (!strip || index < 0) return
    const shouldSmooth = Boolean(prevStrip) && prevIndex !== undefined && prevIndex >= 0 && prevIndex !== index
    centerThumbnail(shouldSmooth)
}, { flush: 'post' })

watch([thumbnailStrip, () => props.virtualThumbnail, () => props.open], ([strip, virtual, opened], [, prevVirtual], onCleanup) => {
    if (!opened || !strip) return
    const viewport = strip.getViewportElement()
    if (!viewport) return

    /** 用户直接操作缩略图轨道时立即中断自动居中补间，避免与手势抢占控制权。 */
    const handleManualInteract = () => {
        cancelThumbnailScrollAnimation()
    }
    viewport.addEventListener('pointerdown', handleManualInteract, { passive: true })
    viewport.addEventListener('wheel', handleManualInteract, { passive: true })

    if (!virtual) {
        if (prevVirtual) {
            void nextTick(() => {
                if (props.open && !props.virtualThumbnail) centerThumbnail(false)
            })
        }
        onCleanup(() => {
            viewport.removeEventListener('pointerdown', handleManualInteract)
            viewport.removeEventListener('wheel', handleManualInteract)
        })
        return
    }

    /** 同步读取滚动偏移到虚拟窗口状态，确保手动滚轮/拖滚动条实时挂载可见项。 */
    const handleViewportScroll = () => {
        virtualScrollLeft.value = viewport.scrollLeft
    }
    viewport.addEventListener('scroll', handleViewportScroll, { passive: true })

    /** 仅当测量宽度实际变化时更新视口宽度并重居中，避免初始绑定打断动画。 */
    const syncViewportWidth = () => {
        const nextWidth = viewport.clientWidth
        if (nextWidth > 0 && nextWidth !== virtualViewportWidth.value) {
            virtualViewportWidth.value = nextWidth
            void nextTick(() => {
                if (thumbnailScrollRafId === undefined && props.open && props.virtualThumbnail) {
                    centerThumbnail(false)
                }
            })
        }
    }

    let cleanupResize: (() => void) | undefined
    if (typeof ResizeObserver === 'function') {
        const resizeObserver = new ResizeObserver(syncViewportWidth)
        resizeObserver.observe(viewport)
        cleanupResize = () => resizeObserver.disconnect()
    }
    else if (typeof window !== 'undefined') {
        window.addEventListener('resize', syncViewportWidth, { passive: true })
        cleanupResize = () => window.removeEventListener('resize', syncViewportWidth)
    }

    void nextTick(() => {
        if (thumbnailScrollRafId === undefined && props.open && props.virtualThumbnail) centerThumbnail(false)
    })

    onCleanup(() => {
        viewport.removeEventListener('pointerdown', handleManualInteract)
        viewport.removeEventListener('wheel', handleManualInteract)
        viewport.removeEventListener('scroll', handleViewportScroll)
        cleanupResize?.()
    })
}, { flush: 'post', immediate: true })

watch(() => props.items.length, () => {
    if (!props.open) return
    void nextTick(() => {
        if (thumbnailScrollRafId === undefined && props.open) {
            centerThumbnail(false)
        }
    })
}, { flush: 'post' })

watch([previewSwipe.isDragging, previewSwipe.isAnimating], ([dragging, animating]) => {
    const busy = dragging || animating
    emit('animating-change', busy)
    if (busy) {
        cancelHeavyMediaHydration()
        isHeavyMediaReady.value = false
        return
    }
    scheduleHeavyMediaHydration()
})

onBeforeUnmount(() => {
    cancelHeavyMediaHydration()
    cancelThumbnailScrollAnimation()
    revokeActiveObjectUrl()
    emit('animating-change', false)
})
</script>

<template>
    <Dialog
        :open="Boolean(activeItem)"
        @update:open="handleOpenUpdate"
    >
        <DialogContent
            v-if="activeItem"
            :show-close-button="false"
            class="dark inset-0 top-0 left-0 h-dvh w-full max-w-none translate-x-0 translate-y-0 gap-0 overflow-clip rounded-none border-0 bg-ds-auth-bg p-0 text-ds-auth-text ring-0 sm:max-w-none data-closed:zoom-out-100 data-open:zoom-in-100"
            @keydown="handlePreviewKeydown"
            @close-auto-focus="emit('close-auto-focus', $event)"
        >
            <DialogTitle class="sr-only">
                {{ activeItem.name }}
            </DialogTitle>
            <DialogDescription class="sr-only">
                {{ resolvedLabels.description }}
            </DialogDescription>
            <p
                class="sr-only"
                aria-live="polite"
                aria-atomic="true"
            >
                {{ activeItem.name }}，{{ index + 1 }} / {{ items.length }}
            </p>
            <div class="absolute top-[max(0.875rem,env(safe-area-inset-top))] right-[max(0.875rem,env(safe-area-inset-right))] z-10 flex gap-2 md:top-6 md:right-6 md:gap-3">
                <Button
                    v-if="canDownloadActive"
                    type="button"
                    variant="ghost"
                    size="icon"
                    class="size-10 rounded-[10px] [&_svg]:size-[18px] md:size-[38px]"
                    :class="previewControlClass"
                    :aria-label="resolvedLabels.downloadOriginal"
                    :title="resolvedLabels.downloadOriginal"
                    @click="downloadItem(activeItem)"
                >
                    <Icon name="askx-actions:download" />
                </Button>
                <DialogClose as-child>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        class="size-10 rounded-[10px] [&_svg]:size-[18px] md:size-[38px]"
                        :class="previewControlClass"
                        :aria-label="resolvedLabels.close"
                        :title="resolvedLabels.close"
                    >
                        <Icon name="askx-actions:close" />
                    </Button>
                </DialogClose>
            </div>

            <div
                ref="previewStageViewport"
                class="relative size-full min-h-0 min-w-0 touch-pan-y overflow-hidden select-none"
                :class="items.length > 1 ? (previewSwipe.isDragging.value ? 'cursor-grabbing' : 'cursor-grab') : ''"
                @pointerdown="previewSwipe.onPointerDown"
                @pointermove="previewSwipe.onPointerMove"
                @pointerup="previewSwipe.onPointerUp"
                @pointercancel="previewSwipe.onPointerCancel"
                @wheel="previewSwipe.onWheel"
            >
                <Button
                    v-if="items.length > 1"
                    type="button"
                    variant="ghost"
                    size="icon"
                    shape="pill"
                    class="hidden absolute top-1/2 left-2 z-20 size-9 -translate-y-1/2 aria-disabled:opacity-35 md:left-6 md:inline-flex md:size-11"
                    :class="previewControlClass"
                    :aria-disabled="activeThumbnailIndex === 0"
                    :aria-label="resolvedLabels.prev"
                    :title="resolvedLabels.prev"
                    @click="stepPreview(-1)"
                >
                    <Icon name="askx-navigation:chevron-left" />
                </Button>
                <div
                    class="relative size-full will-change-transform"
                    :style="previewSwipe.trackStyle.value"
                >
                    <div
                        v-for="slide in visibleSlides"
                        :key="slide.index"
                        class="absolute inset-0 grid place-items-center"
                        :aria-hidden="slide.offset !== 0 ? 'true' : undefined"
                        :style="getSlidePositionStyle(slide.offset)"
                    >
                        <div
                            class="grid w-full min-w-0 grid-rows-[minmax(0,1fr)] place-items-center"
                            :class="items.length > 1
                                ? 'h-[50dvh] max-h-[max(2rem,calc(100dvh-14rem))] max-w-[calc(100vw-1.5rem)] md:h-[48dvh] md:max-w-[80vw]'
                                : 'h-[60dvh] max-w-[calc(100vw-1.5rem)] md:h-[56dvh] md:max-w-[80vw]'"
                        >
                            <p
                                v-if="slide.offset === 0 && mediaError"
                                role="status"
                                class="text-center text-sm text-ds-auth-muted"
                            >
                                {{ resolvedLabels.mediaError }}
                            </p>
                            <img
                                v-else-if="slide.item.kind === 'image' && slide.mediaUrl"
                                :src="slide.mediaUrl"
                                :alt="slide.item.name"
                                class="h-full min-h-0 w-full object-contain select-none"
                                draggable="false"
                                @error="slide.offset === 0 && showMediaError($event)"
                            >
                            <video
                                v-else-if="slide.item.kind === 'video' && slide.offset === 0 && isHeavyMediaReady && slide.mediaUrl"
                                :src="slide.mediaUrl"
                                controls
                                playsinline
                                preload="metadata"
                                data-swipe-ignore
                                class="max-h-full min-h-0 max-w-full cursor-auto rounded-lg bg-ds-auth-bg"
                                @error="showMediaError"
                            />
                            <div
                                v-else-if="slide.item.kind === 'video' && (slide.item.file || slide.item.url)"
                                class="relative flex aspect-video max-h-full w-full max-w-2xl items-center justify-center overflow-hidden rounded-xl border border-ds-auth-border bg-ds-auth-surface"
                            >
                                <img
                                    v-if="slide.item.thumbnailUrl"
                                    :src="slide.item.thumbnailUrl"
                                    alt=""
                                    class="size-full object-contain"
                                    draggable="false"
                                >
                                <div class="absolute flex size-14 items-center justify-center rounded-full border border-ds-auth-border bg-ds-overlay-scrim text-ds-auth-text backdrop-blur-sm">
                                    <Icon
                                        name="askx-actions:play"
                                        class="size-6"
                                        aria-hidden="true"
                                    />
                                </div>
                            </div>
                            <CsAudioPreview
                                v-else-if="slide.item.kind === 'audio' && slide.offset === 0 && isHeavyMediaReady && slide.mediaUrl"
                                :src="slide.mediaUrl"
                                :labels="audioLabels"
                                data-swipe-ignore
                                class="w-full max-w-lg cursor-auto border-ds-auth-border bg-ds-auth-surface text-ds-auth-text"
                            />
                            <div
                                v-else-if="slide.item.kind === 'audio' && (slide.item.file || slide.item.url)"
                                class="flex w-full max-w-lg items-center gap-4 rounded-xl border border-ds-auth-border bg-ds-auth-surface p-4 text-ds-auth-text"
                            >
                                <div class="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                    <Icon
                                        name="askx-actions:play"
                                        class="size-5"
                                        aria-hidden="true"
                                    />
                                </div>
                                <p class="truncate text-sm font-medium">
                                    {{ slide.item.name }}
                                </p>
                            </div>
                            <section
                                v-else
                                :aria-label="slide.offset === 0 ? resolvedLabels.fileCardLabel : undefined"
                                class="flex w-full max-w-sm flex-col items-center rounded-[20px] border border-ds-auth-border bg-ds-auth-surface px-7 py-8 text-center shadow-lg backdrop-blur-md"
                            >
                                <div class="flex size-16 items-center justify-center rounded-2xl border border-ds-auth-border bg-ds-text-white/8 text-ds-auth-text">
                                    <Icon
                                        :name="resolvePreviewFileIcon(slide.item.name, slide.item.kind)"
                                        class="size-8"
                                        aria-hidden="true"
                                    />
                                </div>
                                <p
                                    class="mt-5 line-clamp-2 max-w-full break-all text-base font-semibold leading-6 text-ds-auth-text"
                                    :title="slide.item.name"
                                >
                                    {{ slide.item.name }}
                                </p>
                                <div class="mt-2 flex items-center justify-center gap-2 text-xs text-ds-auth-muted">
                                    <Badge
                                        variant="outline"
                                        class="border-ds-auth-border bg-ds-text-white/8 font-mono text-[11px] text-ds-auth-text"
                                    >
                                        {{ getPreviewFileFormatLabel(slide.item.name) }}
                                    </Badge>
                                    <span
                                        v-if="formatPreviewFileSize(slide.item.size)"
                                        class="font-mono tabular-nums"
                                    >{{ formatPreviewFileSize(slide.item.size) }}</span>
                                </div>
                                <p class="mt-3 text-xs leading-5 text-ds-auth-muted">
                                    {{ (slide.item.file || slide.item.downloadUrl || slide.item.url) ? resolvedLabels.unsupportedFileHint : resolvedLabels.unavailableFileHint }}
                                </p>
                                <Button
                                    v-if="slide.item.file || slide.item.downloadUrl || slide.item.url"
                                    type="button"
                                    variant="primary"
                                    :size="40"
                                    class="mt-6 w-full"
                                    :tabindex="slide.offset === 0 ? 0 : -1"
                                    @click="downloadItem(slide.item)"
                                >
                                    <Icon name="askx-actions:download" />
                                    {{ resolvedLabels.downloadFile }}
                                </Button>
                            </section>
                        </div>
                    </div>
                </div>
                <Button
                    v-if="items.length > 1"
                    type="button"
                    variant="ghost"
                    size="icon"
                    shape="pill"
                    class="hidden absolute top-1/2 right-2 z-20 size-9 -translate-y-1/2 aria-disabled:opacity-35 md:right-6 md:inline-flex md:size-11"
                    :class="previewControlClass"
                    :aria-disabled="activeThumbnailIndex === items.length - 1"
                    :aria-label="resolvedLabels.next"
                    :title="resolvedLabels.next"
                    @click="stepPreview(1)"
                >
                    <Icon name="askx-navigation:chevron-right" />
                </Button>
            </div>

            <div
                v-if="items.length > 1"
                data-swipe-ignore
                class="absolute inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-10 h-[88px] min-w-0"
            >
                <ScrollArea
                    ref="thumbnailStrip"
                    orientation="horizontal"
                    class="size-full"
                >
                    <div
                        :data-virtual-nav="props.virtualThumbnail ? 'true' : 'false'"
                        :class="props.virtualThumbnail
                            ? 'relative h-[82px] shrink-0'
                            : 'flex h-[82px] w-max items-center gap-3 px-[calc(50vw-28px)]'"
                        :style="virtualTrackStyle"
                        role="group"
                        :aria-label="resolvedLabels.groupLabel"
                    >
                        <div
                            v-for="entry in renderedThumbnails"
                            :key="entry.item.id"
                            :data-thumbnail-index="entry.index"
                            :class="[
                                'flex size-14 shrink-0',
                                props.virtualThumbnail ? 'absolute top-[13px] left-0' : 'relative',
                                entry.index === activeThumbnailIndex ? 'z-10' : undefined,
                            ]"
                            :style="props.virtualThumbnail ? { transform: `translate3d(${entry.offsetPx}px, 0, 0)` } : undefined"
                        >
                            <Button
                                type="button"
                                variant="ghost"
                                square
                                class="relative size-14 shrink-0 overflow-hidden rounded-[10px] border-2 bg-ds-auth-surface p-0 text-ds-auth-text transition-[transform,opacity,border-color] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform hover:bg-ds-text-white/12 motion-reduce:transition-none"
                                :class="entry.index === activeThumbnailIndex ? 'z-10 scale-[1.22] border-primary opacity-100 shadow-md' : 'scale-100 border-transparent opacity-65 hover:border-ds-auth-border hover:opacity-95'"
                                :style="{ transitionDuration: `${previewTransitionDurationMs}ms` }"
                                :aria-current="entry.index === activeThumbnailIndex ? 'true' : undefined"
                                :aria-label="entry.item.name"
                                :title="entry.item.name"
                                @click="jumpToPreview(entry.index)"
                            >
                                <Icon
                                    :name="resolvePreviewFileIcon(entry.item.name, entry.item.kind)"
                                    class="size-5"
                                    aria-hidden="true"
                                />
                                <img
                                    v-if="entry.item.thumbnailUrl || (entry.item.kind === 'image' && entry.item.url)"
                                    :src="entry.item.thumbnailUrl || entry.item.url"
                                    alt=""
                                    class="absolute inset-0 size-full bg-ds-auth-bg object-cover"
                                    loading="lazy"
                                    draggable="false"
                                    @error="($event.currentTarget as HTMLImageElement).style.visibility = 'hidden'"
                                >
                            </Button>
                        </div>
                    </div>
                </ScrollArea>
            </div>
        </DialogContent>
    </Dialog>
</template>
