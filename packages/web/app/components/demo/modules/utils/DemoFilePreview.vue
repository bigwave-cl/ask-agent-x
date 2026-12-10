<script setup lang="ts">
import { DialogContent, DialogOverlay, DialogPortal } from 'reka-ui'
import AudioPreview from '@/components/common/audio-preview/index.vue'
import { Button } from '@/components/ui/button'
import Dialog from '@/components/ui/dialog/Dialog.vue'
import DialogClose from '@/components/ui/dialog/DialogClose.vue'
import DialogDescription from '@/components/ui/dialog/DialogDescription.vue'
import DialogTitle from '@/components/ui/dialog/DialogTitle.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import { getFilePreviewKind, useFilePreview } from '@/composables/useFilePreview'
import { useHorizontalSwipe } from '@/composables/useHorizontalSwipe'
import { useVideoThumbnailQueue } from '@/composables/useVideoThumbnailQueue'
import DemoCopyButton from '../../components/DemoCopyButton.vue'
import DemoSection from '../../components/DemoSection.vue'

defineOptions({ name: 'DemoFilePreview' })

/** 附件列表中单条本地文件的展示与裁切状态。 */
interface DemoPreviewFileItem {
    /** 列表稳定主键，支持同名文件并存。 */
    readonly id: number
    /** 用户选择的原始本地文件。 */
    readonly file: File
    /** 归一化后的预览媒体大类。 */
    readonly kind: ReturnType<typeof getFilePreviewKind>
}

/** 示例区段是否展开。 */
const isOpen = defineModel<boolean>({ default: false })
/** 支持多选的原生文件选择器。 */
const input = ref<HTMLInputElement | null>(null)
/** 当前示例中已选的本地文件与稳定的列表标识。 */
const files = shallowRef<DemoPreviewFileItem[]>([])
/** 已就绪的本地图片或视频封面对象 URL，按列表项 ID 索引。 */
const thumbnailUrlsById = shallowRef<Record<number, string>>({})
/** 仍在排队或执行封面裁切的视频列表项 ID 集合。 */
const pendingThumbnailIds = shallowRef<Record<number, true>>({})
/** 同名文件也使用各自的列表标识。 */
let nextFileId = 0
/** 每个列表项对应的视频裁切取消控制器。 */
const thumbnailAbortControllers = new Map<number, AbortController>()
/** 可供快速切换的视频裁切最大并发数选项。 */
const concurrencyPresets = [1, 2, 3, 4, 6] as const
/** 预览和下载共享当前页面的本地文件。 */
const { active, items, openGroup, goTo, move, close, download } = useFilePreview()
/** 缩略图轨道的可滚动视口。 */
const thumbnailStrip = useTemplateRef<InstanceType<typeof ScrollArea>>('thumbnailStrip')
/** 全屏预览主舞台视口，用于测量滑行步长。 */
const previewStageViewport = useTemplateRef<HTMLElement>('previewStageViewport')
/** 三槽位轨道中相邻滑块间距（像素），对应 Swiper spaceBetween。 */
const previewSlideGap = 24
/** 底部缩略图固定布局宽度与间距之和（56 + 12），纯 transform 缩放避免 Layout 重排。 */
const thumbnailStepPx = 68
/** 底部缩略图固定布局宽度的一半（56 / 2）。 */
const thumbnailHalfPx = 28
/** 切页动画结束后等待浏览器空闲前的最小静置防抖时长（毫秒）。 */
const heavyMediaIdleDelayMs = 100
/** 点击底部缩略图跨多张跳转时，在滑行动画完成前暂存的目标索引。 */
const pendingTargetIndex = ref<number | null>(null)
/** 当前页重媒体（视频/音频）是否已完成动画并在浏览器空闲时获准挂载加载。 */
const isHeavyMediaReady = ref(false)
/** 空闲加载防抖计时器句柄。 */
let heavyMediaDelayTimer: ReturnType<typeof setTimeout> | undefined
/** 浏览器 requestIdleCallback 句柄。 */
let heavyMediaIdleHandle: number | undefined
/** 视频封面异步裁切队列，默认同时活跃 3 个 Worker 任务。 */
const videoThumbnailQueue = useVideoThumbnailQueue({ maxConcurrency: 3 })
/** 全屏预览区的触屏/鼠标拖拽与触控板左右滑动手势控制。 */
const previewSwipe = useHorizontalSwipe({
    enabled: () => (active.value?.total ?? 0) > 1,
    canMovePrev: () => (active.value?.index ?? 0) > 0,
    canMoveNext: () => Boolean(active.value && active.value.index < active.value.total - 1),
    getViewportWidth: () => previewStageViewport.value?.clientWidth ?? 0,
    slideGap: previewSlideGap,
    onSwipe: direction => {
        const target = pendingTargetIndex.value
        pendingTargetIndex.value = null
        if (target !== null) {
            goTo(target)
            return
        }
        move(direction)
    },
})
/** 当前图片或视频是否加载失败。 */
const mediaError = ref(false)
/** 显示无法开始预览或下载的提示。 */
const toast = useToast()
/** 在弹层关闭后恢复到打开它的按钮。 */
let previewTrigger: HTMLElement | undefined
/** 音频播放器的无障碍标签与错误文案。 */
const audioLabels = { play: '播放音频', pause: '暂停音频', seek: '音频进度', error: '此音频无法播放。' }
/** 黑色预览画布上的浮动按钮。 */
const previewControlClass = 'border border-ds-text-white/15 bg-ds-text-white/2 text-ds-text-white/90 hover:border-ds-text-white/30 hover:bg-ds-text-white/10 hover:text-ds-text-white focus-visible:ring-ds-text-white/40'
/** 每种附件在列表中的标签和默认图标。 */
const kinds = {
    image: { label: '图片', icon: 'askx-objects:file-image' },
    video: { label: '视频', icon: 'askx-objects:video' },
    audio: { label: '音频', icon: 'askx-actions:play' },
    file: { label: '文件', icon: 'askx-objects:file' },
} satisfies Record<ReturnType<typeof getFilePreviewKind>, { label: string, icon: string }>
/** 普通文件常见后缀对应的本地语义图标。 */
const ordinaryFileIcons: Readonly<Record<string, string>> = {
    md: 'askx-objects:file-markdown',
    mdx: 'askx-objects:file-markdown',
    json: 'askx-objects:file-json',
    jsonc: 'askx-objects:file-json',
    txt: 'askx-objects:file-text',
    csv: 'askx-objects:file-text',
    html: 'askx-objects:file-html',
    xml: 'askx-objects:file-html',
    vue: 'askx-objects:file-html',
    css: 'askx-objects:file-style',
    scss: 'askx-objects:file-style',
    less: 'askx-objects:file-style',
    sh: 'askx-objects:file-shell',
    bash: 'askx-objects:file-shell',
    zsh: 'askx-objects:file-shell',
    yaml: 'askx-objects:file-config',
    yml: 'askx-objects:file-config',
    toml: 'askx-objects:file-config',
    ini: 'askx-objects:file-config',
    env: 'askx-objects:file-config',
    ts: 'askx-objects:file-code',
    tsx: 'askx-objects:file-code',
    js: 'askx-objects:file-code',
    jsx: 'askx-objects:file-code',
    py: 'askx-objects:file-code',
    go: 'askx-objects:file-code',
    rs: 'askx-objects:file-code',
    java: 'askx-objects:file-code',
    sql: 'askx-objects:file-code',
}
/** 按原始 File 引用映射已就绪封面，供全屏底部缩略图条与相邻滑块直接复用。 */
const thumbnailUrlByFile = computed(() => {
    const map = new Map<File, string>()
    for (const item of files.value) {
        const url = thumbnailUrlsById.value[item.id]
        if (url && !map.has(item.file)) map.set(item.file, url)
    }
    return map
})
/** 底部导航条当前应高亮居中的索引：点击缩略图时立刻响应目标索引，实现手眼同步过渡。 */
const activeThumbnailIndex = computed(() => pendingTargetIndex.value ?? active.value?.index ?? -1)
/** Swiper Virtual 风格的三槽位可见滑块（上一项 / 当前项 / 下一项），跨页跳转时临时装载目标页以保持平滑滑入。 */
const visibleSlides = computed(() => {
    const current = active.value
    if (!current) return []
    const slides: {
        /** 组内真实索引，用作 DOM 稳定 key 以避免归位闪烁。 */
        readonly index: number
        /** 相对当前项的槽位偏移：-1 左槽、0 中槽、1 右槽。 */
        readonly offset: -1 | 0 | 1
        /** 对应的原始文件。 */
        readonly file: File
        /** 归一化预览类型。 */
        readonly kind: ReturnType<typeof getFilePreviewKind>
        /** 当前槽位可渲染的媒体地址（当前页用 active.url，相邻页复用已缓存地址）。 */
        readonly mediaUrl: string | null
    }[] = []

    const target = pendingTargetIndex.value
    const prevIndex = target !== null && target < current.index ? target : current.index - 1
    const nextIndex = target !== null && target > current.index ? target : current.index + 1

    const prevItem = items.value[prevIndex]
    if (prevItem) {
        slides.push({
            index: prevIndex,
            offset: -1,
            file: prevItem.file,
            kind: prevItem.kind,
            mediaUrl: thumbnailUrlByFile.value.get(prevItem.file) ?? null,
        })
    }

    slides.push({
        index: current.index,
        offset: 0,
        file: current.file,
        kind: current.kind,
        mediaUrl: current.url ?? thumbnailUrlByFile.value.get(current.file) ?? null,
    })

    const nextItem = items.value[nextIndex]
    if (nextItem) {
        slides.push({
            index: nextIndex,
            offset: 1,
            file: nextItem.file,
            kind: nextItem.kind,
            mediaUrl: thumbnailUrlByFile.value.get(nextItem.file) ?? null,
        })
    }
    return slides
})
/** 预览 Hook 与视频封面裁切队列的最小示例。 */
const usageCode = [
    'const { active, items, openGroup, goTo, move, close, download } = useFilePreview()',
    'const thumbnailQueue = useVideoThumbnailQueue({ maxConcurrency: 3 })',
    'const coverBlob = await thumbnailQueue.enqueue(videoFile) // Worker 异步裁切封面',
    'openGroup(files, file) // 从选中的媒体打开整组预览',
    'goTo(index) // 跳到组内指定位置',
    'move(-1) // 上一个文件 / move(1) 下一个文件',
    'download(file) // 手动下载原文件',
].join('\n')

/** 为指定列表项记录生成的封面对象 URL，并在替换时释放旧地址。 */
function setItemThumbnailUrl(id: number, url: string): void {
    const previous = thumbnailUrlsById.value[id]
    if (previous) URL.revokeObjectURL(previous)
    thumbnailUrlsById.value = { ...thumbnailUrlsById.value, [id]: url }
}

/** 更新指定列表项的视频封面加载标记。 */
function setItemThumbnailPending(id: number, pending: boolean): void {
    if (pending) {
        pendingThumbnailIds.value = { ...pendingThumbnailIds.value, [id]: true }
        return
    }
    if (!pendingThumbnailIds.value[id]) return
    const { [id]: _, ...rest } = pendingThumbnailIds.value
    pendingThumbnailIds.value = rest
}

/** 取消并释放单个列表项的裁切任务及封面对象 URL。 */
function releaseItemThumbnail(id: number): void {
    const controller = thumbnailAbortControllers.get(id)
    if (controller) {
        controller.abort()
        thumbnailAbortControllers.delete(id)
    }
    setItemThumbnailPending(id, false)
    const existing = thumbnailUrlsById.value[id]
    if (!existing) return
    URL.revokeObjectURL(existing)
    const { [id]: _, ...rest } = thumbnailUrlsById.value
    thumbnailUrlsById.value = rest
}

/** 为新增的列表项生成图片缩略图，或将视频入队至 Worker 异步裁切封面。 */
function prepareItemThumbnails(added: readonly DemoPreviewFileItem[]): void {
    for (const item of added) {
        if (item.kind === 'image') {
            setItemThumbnailUrl(item.id, URL.createObjectURL(item.file))
            continue
        }
        if (item.kind !== 'video') continue

        const controller = new AbortController()
        thumbnailAbortControllers.set(item.id, controller)
        setItemThumbnailPending(item.id, true)
        void videoThumbnailQueue.enqueue(item.file, { signal: controller.signal }).then(blob => {
            if (thumbnailAbortControllers.get(item.id) === controller) {
                thumbnailAbortControllers.delete(item.id)
            }
            setItemThumbnailPending(item.id, false)
            if (!blob || controller.signal.aborted) return
            if (!files.value.some(entry => entry.id === item.id)) return
            setItemThumbnailUrl(item.id, URL.createObjectURL(blob))
        })
    }
}

/** 提取文件名的扩展名（小写），用于语义图标与格式徽标。 */
function getFileExtension(file: File): string {
    return /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? ''
}

/** 解析文件在列表、缩略图与全屏卡片中使用的本地图标。 */
function resolvePreviewIcon(file: File, kind: ReturnType<typeof getFilePreviewKind>): string {
    if (kind !== 'file') return kinds[kind].icon
    return ordinaryFileIcons[getFileExtension(file)] ?? kinds.file.icon
}

/** 将字节数格式化为易读的文件大小文本。 */
function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
    const value = bytes / (1024 ** exponent)
    return `${exponent === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[exponent]}`
}

/** 生成普通文件卡片上的格式标签（如 MD、PDF、FILE）。 */
function getFileFormatLabel(file: File): string {
    const ext = getFileExtension(file)
    return ext ? ext.toUpperCase() : 'FILE'
}

/** 保存用户本次选择的本地文件，并异步触发视频封面裁切。 */
function selectFiles(event: Event) {
    /** 原生选择器提供当前文件。 */
    const target = event.currentTarget as HTMLInputElement
    /** 先读取文件，再重置选择器以支持重选同一文件。 */
    const selected = Array.from(target.files ?? [], file => ({ id: ++nextFileId, file, kind: getFilePreviewKind(file) }))
    target.value = ''
    if (!selected.length) return
    files.value = [...files.value, ...selected]
    prepareItemThumbnails(selected)
}

/** 移除单个列表文件，并取消其未完成的封面裁切任务。 */
function removeFile(id: number) {
    releaseItemThumbnail(id)
    files.value = files.value.filter(item => item.id !== id)
}

/** 清空当前附件列表，并释放全部封面对象 URL 与未完成任务。 */
function clearFiles() {
    for (const item of files.value) releaseItemThumbnail(item.id)
    files.value = []
}

/** 调整视频封面裁切队列的最大活跃并发数。 */
function updateConcurrency(limit: number) {
    videoThumbnailQueue.setMaxConcurrency(limit)
}

/** 从当前附件列表中点击的媒体开始组预览。 */
function openPreview(file: File, event: MouseEvent) {
    if (!openGroup(files.value.map(item => item.file), file)) {
        toast.error('无法打开此文件的预览。')
        return
    }
    if (event.currentTarget instanceof HTMLElement) previewTrigger = event.currentTarget
}

/** 计算三槽位轨道内每个滑块的水平偏移样式。 */
function getSlidePositionStyle(offset: -1 | 0 | 1): Record<string, string> {
    if (offset === -1) return { transform: `translate3d(calc(-100% - ${previewSlideGap}px), 0, 0)` }
    if (offset === 1) return { transform: `translate3d(calc(100% + ${previewSlideGap}px), 0, 0)` }
    return { transform: 'translate3d(0, 0, 0)' }
}

/** 沿指定方向平滑切换到相邻文件，并让底部缩略图条同步启动过渡。 */
function stepPreview(direction: -1 | 1): boolean {
    const current = active.value
    if (!current) return false
    const target = current.index + direction
    if (target < 0 || target >= items.value.length) return false
    pendingTargetIndex.value = target
    if (!previewSwipe.swipeTo(direction)) {
        pendingTargetIndex.value = null
        return false
    }
    return true
}

/** 从底部缩略图跳转：无论相邻或跨多张，均按方向通过主舞台平滑滑入目标页。 */
function jumpToPreview(index: number): void {
    const current = active.value
    if (!current || index < 0 || index >= items.value.length) return
    if (index === activeThumbnailIndex.value) return
    if (index === current.index) {
        pendingTargetIndex.value = null
        previewSwipe.reset()
        return
    }
    const direction: -1 | 1 = index > current.index ? 1 : -1
    pendingTargetIndex.value = index
    if (!previewSwipe.swipeTo(direction)) {
        pendingTargetIndex.value = null
        goTo(index)
    }
}

/** 切换组内文件，视频和进度滑块继续使用原生方向键操作。 */
function handlePreviewKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.target instanceof Element && event.target.closest('video, input[type="range"]')) return

    if (stepPreview(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault()
}

/** 只展示当前媒体地址对应的加载错误。 */
function showMediaError(event: Event) {
    /** 触发错误的图片或视频节点。 */
    const media = event.currentTarget as HTMLImageElement | HTMLVideoElement
    if (media.src === active.value?.url) mediaError.value = true
}

/** 下载选中的原始文件。 */
function downloadFile(file: File) {
    if (!download(file)) toast.error('无法下载此文件。')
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
    const current = active.value
    if (!current || previewSwipe.isDragging.value || previewSwipe.isAnimating.value) {
        isHeavyMediaReady.value = false
        return
    }
    if (current.kind !== 'video' && current.kind !== 'audio') {
        isHeavyMediaReady.value = true
        return
    }

    const expectedIndex = current.index
    const expectedFile = current.file
    heavyMediaDelayTimer = setTimeout(() => {
        heavyMediaDelayTimer = undefined
        const commitIfStillIdle = () => {
            heavyMediaIdleHandle = undefined
            if (previewSwipe.isDragging.value || previewSwipe.isAnimating.value) return
            if (active.value?.index !== expectedIndex || active.value?.file !== expectedFile) return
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

/** 弹层关闭时释放当前预览，结束媒体播放并清空待跳状态。 */
function updatePreviewOpen(opened: boolean) {
    if (!opened) {
        cancelHeavyMediaHydration()
        isHeavyMediaReady.value = false
        pendingTargetIndex.value = null
        previewSwipe.reset()
        videoThumbnailQueue.resume()
        close()
    }
}

/** 弹层完成关闭后将键盘焦点交还给触发按钮。 */
function restorePreviewFocus(event: Event) {
    event.preventDefault()
    if (active.value) return
    previewTrigger?.focus()
    previewTrigger = undefined
}

/** 将选中的缩略图在轨道中水平居中，使用固定步长与纯合成缩放避免每帧重排卡顿。 */
function centerThumbnail(smooth: boolean) {
    const index = activeThumbnailIndex.value
    const viewport = thumbnailStrip.value?.getViewportElement()
    if (!viewport || index < 0) return

    const track = viewport.querySelector<HTMLElement>('[role="group"]')
    const leftPadding = track ? Number.parseFloat(getComputedStyle(track).paddingLeft) || 0 : 0
    const targetLeft = Math.max(0, leftPadding + index * thumbnailStepPx + thumbnailHalfPx - viewport.clientWidth / 2)
    const reducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches

    thumbnailStrip.value?.scrollTo({
        left: targetLeft,
        behavior: smooth && !reducedMotion ? 'smooth' : 'auto',
    })
}

watch([thumbnailStrip, activeThumbnailIndex], ([strip, index], [prevStrip, prevIndex]) => {
    if (!strip || index < 0) return
    const shouldSmooth = Boolean(prevStrip) && prevIndex !== undefined && prevIndex >= 0 && prevIndex !== index
    centerThumbnail(shouldSmooth)
}, { flush: 'post' })
watch(() => [active.value?.index, active.value?.url], () => {
    mediaError.value = false
    pendingTargetIndex.value = null
    isHeavyMediaReady.value = false
    previewSwipe.reset()
    scheduleHeavyMediaHydration()
}, { flush: 'sync' })
watch([previewSwipe.isDragging, previewSwipe.isAnimating], ([dragging, animating]) => {
    if (dragging || animating) {
        cancelHeavyMediaHydration()
        isHeavyMediaReady.value = false
        videoThumbnailQueue.pause()
        return
    }
    videoThumbnailQueue.resume()
    scheduleHeavyMediaHydration()
})
watch(isOpen, updatePreviewOpen)

onBeforeUnmount(() => {
    cancelHeavyMediaHydration()
    videoThumbnailQueue.resume()
    for (const controller of thumbnailAbortControllers.values()) controller.abort()
    thumbnailAbortControllers.clear()
    pendingThumbnailIds.value = {}
    for (const url of Object.values(thumbnailUrlsById.value)) URL.revokeObjectURL(url)
    thumbnailUrlsById.value = {}
})
</script>

<template>
    <DemoSection
        v-model="isOpen"
        title="useFilePreview"
        description="全屏查看并左右滑动切换图片、视频、音频与普通文件，视频封面由 Worker 裁切队列异步生成，普通文件展示卡片并支持下载。"
        sec-key="utils-file-preview"
    >
        <article class="grid gap-5 rounded-2xl border bg-background p-5 sm:p-7">
            <input
                ref="input"
                type="file"
                hidden
                multiple
                @change="selectFiles"
            >
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-3">
                    <Button
                        type="button"
                        :size="36"
                        @click="input?.click()"
                    >
                        <Icon name="askx-actions:paperclip" />
                        选择文件
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        :size="36"
                        :disabled="!files.length"
                        @click="clearFiles"
                    >
                        清空
                    </Button>
                    <span
                        class="text-xs text-muted-foreground"
                        aria-live="polite"
                    >{{ files.length }} 个文件</span>
                </div>

                <div class="flex flex-wrap items-center gap-2 rounded-xl border bg-card/70 px-3 py-1.5 text-xs text-muted-foreground">
                    <span>视频裁切并发</span>
                    <div
                        class="flex items-center gap-1"
                        role="group"
                        aria-label="视频封面最大活跃裁切数"
                    >
                        <Button
                            v-for="preset in concurrencyPresets"
                            :key="preset"
                            type="button"
                            :variant="videoThumbnailQueue.maxConcurrency.value === preset ? 'soft' : 'ghost'"
                            size="xs"
                            class="min-w-6 px-2 font-mono text-xs"
                            :aria-pressed="videoThumbnailQueue.maxConcurrency.value === preset"
                            @click="updateConcurrency(preset)"
                        >
                            {{ preset }}
                        </Button>
                    </div>
                    <span
                        class="font-mono text-[11px] tabular-nums"
                        aria-live="polite"
                    >
                        活跃 {{ videoThumbnailQueue.activeCount.value }}/{{ videoThumbnailQueue.maxConcurrency.value }} · 排队 {{ videoThumbnailQueue.queuedCount.value }}
                    </span>
                </div>
            </div>

            <ul
                v-if="files.length"
                class="grid gap-2"
                aria-label="附件"
            >
                <li
                    v-for="{ id, file, kind } in files"
                    :key="id"
                    class="flex items-center gap-3 rounded-xl border bg-card p-3"
                >
                    <div class="relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                        <Icon
                            :name="resolvePreviewIcon(file, kind)"
                            class="size-5 text-muted-foreground"
                            aria-hidden="true"
                        />
                        <img
                            v-if="thumbnailUrlsById[id]"
                            :src="thumbnailUrlsById[id]"
                            alt=""
                            class="absolute inset-0 size-full object-cover"
                            loading="lazy"
                            draggable="false"
                            @error="($event.currentTarget as HTMLImageElement).style.visibility = 'hidden'"
                        >
                    </div>
                    <div class="min-w-0 flex-1">
                        <p
                            class="truncate text-sm font-medium"
                            :title="file.name"
                        >
                            {{ file.name }}
                        </p>
                        <p class="text-xs text-muted-foreground">
                            {{ kinds[kind].label }}
                            <template v-if="kind === 'file'">
                                · {{ getFileFormatLabel(file) }} · {{ formatFileSize(file.size) }}
                            </template>
                            <template v-else-if="kind === 'video' && pendingThumbnailIds[id]">
                                · 封面生成中
                            </template>
                        </p>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        :size="36"
                        :aria-label="`预览 ${file.name}`"
                        @click="openPreview(file, $event)"
                    >
                        预览
                    </Button>
                    <Button
                        v-if="kind === 'file'"
                        type="button"
                        variant="ghost"
                        size="icon"
                        :aria-label="`下载 ${file.name}`"
                        :title="`下载 ${file.name}`"
                        @click="downloadFile(file)"
                    >
                        <Icon name="askx-actions:download" />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        :size="36"
                        :aria-label="`移除 ${file.name}`"
                        @click="removeFile(id)"
                    >
                        <Icon name="askx-actions:close" />
                    </Button>
                </li>
            </ul>
            <p
                v-else
                class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground"
            >
                请选择本地图片、视频、音频或普通文件。视频文件将通过 Worker 队列异步裁切封面（默认最多同时活跃 3 个）。
            </p>

            <div class="grid gap-2 rounded-xl bg-muted/45 p-4">
                <div class="flex items-center justify-between gap-2">
                    <strong class="text-sm">Hook 用法</strong>
                    <DemoCopyButton
                        :text="usageCode"
                        label="复制代码"
                        copied-label="已复制"
                    />
                </div>
                <code class="block whitespace-pre-wrap rounded-lg bg-background p-3 font-mono text-xs leading-5 text-muted-foreground">{{ usageCode }}</code>
            </div>

            <Dialog
                :open="Boolean(active)"
                @update:open="updatePreviewOpen"
            >
                <DialogPortal v-if="active">
                    <DialogOverlay
                        data-slot="dialog-overlay"
                        class="fixed inset-0 z-50"
                    />
                    <DialogContent
                        data-slot="dialog-content"
                        class="dark fixed inset-0 z-50 h-dvh w-full overflow-clip bg-black text-ds-text-white outline-none"
                        @keydown="handlePreviewKeydown"
                        @close-auto-focus="restorePreviewFocus"
                    >
                        <DialogTitle class="sr-only">
                            {{ active.file.name }}
                        </DialogTitle>
                        <DialogDescription class="sr-only">
                            使用左右方向键或左右滑动切换文件，按 Escape 关闭预览。
                        </DialogDescription>
                        <p
                            class="sr-only"
                            aria-live="polite"
                            aria-atomic="true"
                        >
                            {{ active.file.name }}，{{ active.index + 1 }} / {{ active.total }}
                        </p>
                        <div class="absolute top-3.5 right-3.5 z-10 flex gap-2 md:top-6 md:right-6 md:gap-3">
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                class="size-8 rounded-[10px] md:size-[38px] md:[&_svg]:size-[18px]"
                                :class="previewControlClass"
                                aria-label="下载原文件"
                                title="下载原文件"
                                @click="downloadFile(active.file)"
                            >
                                <Icon name="askx-actions:download" />
                            </Button>
                            <DialogClose as-child>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    class="size-8 rounded-[10px] md:size-[38px] md:[&_svg]:size-[18px]"
                                    :class="previewControlClass"
                                    aria-label="关闭预览"
                                    title="关闭预览"
                                >
                                    <Icon name="askx-actions:close" />
                                </Button>
                            </DialogClose>
                        </div>

                        <div
                            ref="previewStageViewport"
                            class="relative size-full min-h-0 min-w-0 touch-pan-y overflow-hidden select-none"
                            :class="active.total > 1 ? (previewSwipe.isDragging.value ? 'cursor-grabbing' : 'cursor-grab') : ''"
                            @pointerdown="previewSwipe.onPointerDown"
                            @pointermove="previewSwipe.onPointerMove"
                            @pointerup="previewSwipe.onPointerUp"
                            @pointercancel="previewSwipe.onPointerCancel"
                            @wheel="previewSwipe.onWheel"
                        >
                            <Button
                                v-if="active.total > 1"
                                type="button"
                                variant="ghost"
                                size="icon"
                                class="absolute top-1/2 left-2 z-20 size-9 -translate-y-1/2 rounded-full aria-disabled:opacity-35 md:left-6 md:size-11"
                                :class="previewControlClass"
                                :aria-disabled="active.index === 0"
                                aria-label="上一个文件"
                                title="上一个文件"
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
                                        :class="active.total > 1
                                            ? 'h-[50dvh] max-h-[max(2rem,calc(100dvh-14rem))] max-w-[calc(100vw-6rem)] md:h-[48dvh] md:max-w-[80vw]'
                                            : 'h-[60dvh] max-w-[calc(100vw-2rem)] md:h-[56dvh] md:max-w-[80vw]'"
                                    >
                                        <p
                                            v-if="slide.offset === 0 && mediaError"
                                            role="status"
                                            class="text-center text-sm text-ds-text-white/70"
                                        >
                                            浏览器无法预览此文件。
                                        </p>
                                        <img
                                            v-else-if="slide.kind === 'image' && slide.mediaUrl"
                                            :src="slide.mediaUrl"
                                            :alt="slide.file.name"
                                            class="h-full min-h-0 w-full object-contain select-none"
                                            draggable="false"
                                            @error="slide.offset === 0 && showMediaError($event)"
                                        >
                                        <video
                                            v-else-if="slide.kind === 'video' && slide.offset === 0 && isHeavyMediaReady && slide.mediaUrl"
                                            :src="slide.mediaUrl"
                                            controls
                                            playsinline
                                            preload="metadata"
                                            data-swipe-ignore
                                            class="max-h-full min-h-0 max-w-full cursor-auto rounded-lg bg-black"
                                            @error="showMediaError"
                                        />
                                        <div
                                            v-else-if="slide.kind === 'video'"
                                            class="relative flex aspect-video max-h-full w-full max-w-2xl items-center justify-center overflow-hidden rounded-xl border border-ds-text-white/10 bg-ds-text-white/[0.05]"
                                        >
                                            <img
                                                v-if="thumbnailUrlByFile.get(slide.file)"
                                                :src="thumbnailUrlByFile.get(slide.file)"
                                                alt=""
                                                class="size-full object-contain"
                                                draggable="false"
                                            >
                                            <div class="absolute flex size-14 items-center justify-center rounded-full border border-ds-text-white/25 bg-black/55 text-ds-text-white backdrop-blur-sm">
                                                <Icon
                                                    name="askx-actions:play"
                                                    class="size-6"
                                                    aria-hidden="true"
                                                />
                                            </div>
                                        </div>
                                        <AudioPreview
                                            v-else-if="slide.kind === 'audio' && slide.offset === 0 && isHeavyMediaReady && slide.mediaUrl"
                                            :src="slide.mediaUrl"
                                            :labels="audioLabels"
                                            data-swipe-ignore
                                            class="w-full max-w-lg cursor-auto bg-card"
                                        />
                                        <div
                                            v-else-if="slide.kind === 'audio'"
                                            class="flex w-full max-w-lg items-center gap-4 rounded-xl border border-ds-text-white/12 bg-ds-text-white/[0.06] p-4 text-ds-text-white"
                                        >
                                            <div class="flex size-11 shrink-0 items-center justify-center rounded-full bg-ds-brand-default text-ds-text-white">
                                                <Icon
                                                    name="askx-actions:play"
                                                    class="size-5"
                                                    aria-hidden="true"
                                                />
                                            </div>
                                            <p class="truncate text-sm font-medium">
                                                {{ slide.file.name }}
                                            </p>
                                        </div>
                                        <section
                                            v-else
                                            :aria-label="slide.offset === 0 ? '文件预览卡片' : undefined"
                                            class="flex w-full max-w-sm flex-col items-center rounded-[20px] border border-ds-text-white/12 bg-ds-text-white/[0.06] px-7 py-8 text-center shadow-lg backdrop-blur-md"
                                        >
                                            <div class="flex size-16 items-center justify-center rounded-2xl border border-ds-text-white/12 bg-ds-text-white/[0.08] text-ds-text-white">
                                                <Icon
                                                    :name="resolvePreviewIcon(slide.file, slide.kind)"
                                                    class="size-8"
                                                    aria-hidden="true"
                                                />
                                            </div>
                                            <p
                                                class="mt-5 line-clamp-2 max-w-full break-all text-base font-semibold leading-6 text-ds-text-white"
                                                :title="slide.file.name"
                                            >
                                                {{ slide.file.name }}
                                            </p>
                                            <div class="mt-2 flex items-center justify-center gap-2 text-xs text-ds-text-white/60">
                                                <span class="rounded-md border border-ds-text-white/15 bg-ds-text-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-ds-text-white/80">
                                                    {{ getFileFormatLabel(slide.file) }}
                                                </span>
                                                <span class="font-mono tabular-nums">{{ formatFileSize(slide.file.size) }}</span>
                                            </div>
                                            <p class="mt-3 text-xs leading-5 text-ds-text-white/50">
                                                暂不支持在线预览此格式，请下载后查看。
                                            </p>
                                            <Button
                                                type="button"
                                                variant="primary"
                                                :size="40"
                                                class="mt-6 w-full"
                                                :tabindex="slide.offset === 0 ? 0 : -1"
                                                @click="downloadFile(slide.file)"
                                            >
                                                <Icon name="askx-actions:download" />
                                                下载文件
                                            </Button>
                                        </section>
                                    </div>
                                </div>
                            </div>
                            <Button
                                v-if="active.total > 1"
                                type="button"
                                variant="ghost"
                                size="icon"
                                class="absolute top-1/2 right-2 z-20 size-9 -translate-y-1/2 rounded-full aria-disabled:opacity-35 md:right-6 md:size-11"
                                :class="previewControlClass"
                                :aria-disabled="active.index === active.total - 1"
                                aria-label="下一个文件"
                                title="下一个文件"
                                @click="stepPreview(1)"
                            >
                                <Icon name="askx-navigation:chevron-right" />
                            </Button>
                        </div>
                        <div
                            v-if="items.length > 1"
                            data-swipe-ignore
                            class="absolute inset-x-0 bottom-5 z-10 h-[88px] min-w-0"
                        >
                            <ScrollArea
                                ref="thumbnailStrip"
                                orientation="horizontal"
                                class="size-full"
                            >
                                <div
                                    class="flex h-[82px] w-max items-center gap-3 px-[calc(50vw-28px)]"
                                    role="group"
                                    aria-label="组内文件"
                                >
                                    <button
                                        v-for="({ file, kind }, index) in items"
                                        :key="index"
                                        type="button"
                                        class="relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-[10px] border-2 bg-ds-text-white/10 text-ds-text-white/85 outline-none transition-[transform,opacity,border-color] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ds-text-white/70"
                                        :class="index === activeThumbnailIndex ? 'z-10 scale-[1.22] border-ds-brand-default opacity-100 shadow-md' : 'scale-100 border-transparent opacity-65 hover:border-ds-text-white/30 hover:opacity-95'"
                                        :aria-current="index === activeThumbnailIndex ? 'true' : undefined"
                                        :aria-label="file.name"
                                        :title="file.name"
                                        @click="jumpToPreview(index)"
                                    >
                                        <Icon
                                            :name="resolvePreviewIcon(file, kind)"
                                            class="size-5"
                                            aria-hidden="true"
                                        />
                                        <img
                                            v-if="thumbnailUrlByFile.get(file)"
                                            :src="thumbnailUrlByFile.get(file)"
                                            alt=""
                                            class="absolute inset-0 size-full bg-ds-auth-bg object-cover"
                                            loading="lazy"
                                            draggable="false"
                                            @error="($event.currentTarget as HTMLImageElement).style.visibility = 'hidden'"
                                        >
                                    </button>
                                </div>
                            </ScrollArea>
                        </div>
                    </DialogContent>
                </DialogPortal>
            </Dialog>
        </article>
    </DemoSection>
</template>
