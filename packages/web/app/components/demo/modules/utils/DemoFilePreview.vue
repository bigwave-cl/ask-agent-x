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
/** 视频封面异步裁切队列，默认同时活跃 3 个 Worker 任务。 */
const videoThumbnailQueue = useVideoThumbnailQueue({ maxConcurrency: 3 })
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
/** 每种附件在列表中的标签和图标。 */
const kinds = {
    image: { label: '图片', icon: 'askx-objects:file-image' },
    video: { label: '视频', icon: 'askx-objects:video' },
    audio: { label: '音频', icon: 'askx-actions:play' },
    file: { label: '文件', icon: 'askx-objects:file' },
} satisfies Record<ReturnType<typeof getFilePreviewKind>, { label: string, icon: string }>
/** 按原始 File 引用映射已就绪封面，供全屏底部缩略图条直接复用。 */
const thumbnailUrlByFile = computed(() => {
    const map = new Map<File, string>()
    for (const item of files.value) {
        const url = thumbnailUrlsById.value[item.id]
        if (url && !map.has(item.file)) map.set(item.file, url)
    }
    return map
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

/** 切换组内文件，视频和进度滑块继续使用原生方向键操作。 */
function handlePreviewKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.target instanceof Element && event.target.closest('video, input[type="range"]')) return

    if (move(event.key === 'ArrowLeft' ? -1 : 1)) event.preventDefault()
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

/** 弹层关闭时释放当前预览，结束媒体播放。 */
function updatePreviewOpen(opened: boolean) {
    if (!opened) close()
}

/** 弹层完成关闭后将键盘焦点交还给触发按钮。 */
function restorePreviewFocus(event: Event) {
    event.preventDefault()
    if (active.value) return
    previewTrigger?.focus()
    previewTrigger = undefined
}

/** 将选中的缩略图在轨道中水平居中。 */
function centerThumbnail() {
    /** 缩略图滚动区及当前项的可见几何位置。 */
    const viewport = thumbnailStrip.value?.getViewportElement()
    const selected = viewport?.querySelector('[aria-current="true"]')
    if (!viewport || !selected) return
    /** 当前项与滚动视口的边界。 */
    const selectedRect = selected.getBoundingClientRect()
    const viewportRect = viewport.getBoundingClientRect()
    /** 将两边缘的距离换算为中心点之间的距离。 */
    const centerOffset = selectedRect.left - viewportRect.left + (selectedRect.width - viewportRect.width) / 2
    thumbnailStrip.value?.scrollTo({ left: viewport.scrollLeft + centerOffset })
}

watch([thumbnailStrip, () => active.value?.index], centerThumbnail, { flush: 'post' })
watch(() => active.value?.url, () => { mediaError.value = false }, { flush: 'sync' })
watch(isOpen, updatePreviewOpen)

onBeforeUnmount(() => {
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
        description="全屏查看并切换组内的图片、视频和音频，视频封面由 Worker 裁切队列异步生成，普通文件支持直接下载。"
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
                            :name="kinds[kind].icon"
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
                            <template v-if="kind === 'video' && pendingThumbnailIds[id]">
                                · 封面生成中
                            </template>
                        </p>
                    </div>
                    <Button
                        v-if="kind === 'file'"
                        type="button"
                        variant="ghost"
                        :size="36"
                        :aria-label="`下载 ${file.name}`"
                        @click="downloadFile(file)"
                    >
                        下载
                    </Button>
                    <Button
                        v-else
                        type="button"
                        variant="ghost"
                        :size="36"
                        :aria-label="`预览 ${file.name}`"
                        @click="openPreview(file, $event)"
                    >
                        预览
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
                            使用左右方向键切换文件，按 Escape 关闭预览。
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

                        <div class="relative grid size-full min-h-0 min-w-0 place-items-center">
                            <Button
                                v-if="active.total > 1"
                                type="button"
                                variant="ghost"
                                size="icon"
                                class="absolute top-1/2 left-2 z-10 size-9 -translate-y-1/2 rounded-full aria-disabled:opacity-35 md:left-6 md:size-11"
                                :class="previewControlClass"
                                :aria-disabled="active.index === 0"
                                aria-label="上一个文件"
                                title="上一个文件"
                                @click="move(-1)"
                            >
                                <Icon name="askx-navigation:chevron-left" />
                            </Button>
                            <div
                                :key="active.url"
                                class="grid w-full min-w-0 grid-rows-[minmax(0,1fr)] place-items-center"
                                :class="active.total > 1
                                    ? 'h-[50dvh] max-h-[max(2rem,calc(100dvh-14rem))] max-w-[calc(100vw-6rem)] md:h-[48dvh] md:max-w-[80vw]'
                                    : 'h-[60dvh] max-w-[calc(100vw-2rem)] md:h-[56dvh] md:max-w-[80vw]'"
                            >
                                <p
                                    v-if="mediaError"
                                    role="status"
                                    class="text-center text-sm text-ds-text-white/70"
                                >
                                    浏览器无法预览此文件。
                                </p>
                                <img
                                    v-else-if="active.kind === 'image'"
                                    :src="active.url"
                                    :alt="active.file.name"
                                    class="h-full min-h-0 w-full object-contain select-none"
                                    draggable="false"
                                    @error="showMediaError"
                                >
                                <video
                                    v-else-if="active.kind === 'video'"
                                    :src="active.url"
                                    controls
                                    playsinline
                                    preload="metadata"
                                    class="max-h-full min-h-0 max-w-full rounded-lg bg-black"
                                    @error="showMediaError"
                                />
                                <AudioPreview
                                    v-else
                                    :src="active.url"
                                    :labels="audioLabels"
                                    class="w-full max-w-lg bg-card"
                                />
                            </div>
                            <Button
                                v-if="active.total > 1"
                                type="button"
                                variant="ghost"
                                size="icon"
                                class="absolute top-1/2 right-2 z-10 size-9 -translate-y-1/2 rounded-full aria-disabled:opacity-35 md:right-6 md:size-11"
                                :class="previewControlClass"
                                :aria-disabled="active.index === active.total - 1"
                                aria-label="下一个文件"
                                title="下一个文件"
                                @click="move(1)"
                            >
                                <Icon name="askx-navigation:chevron-right" />
                            </Button>
                        </div>
                        <div
                            v-if="items.length > 1"
                            class="absolute inset-x-0 bottom-5 z-10 h-[88px] min-w-0"
                        >
                            <ScrollArea
                                ref="thumbnailStrip"
                                orientation="horizontal"
                                class="size-full"
                            >
                                <div
                                    class="flex h-[82px] w-max items-center gap-2 px-[calc(50vw-38px)]"
                                    role="group"
                                    aria-label="组内文件"
                                >
                                    <button
                                        v-for="({ file, kind }, index) in items"
                                        :key="index"
                                        type="button"
                                        class="relative grid shrink-0 place-items-center overflow-hidden rounded-[10px] border-2 bg-ds-text-white/10 text-ds-text-white/85 outline-none focus-visible:ring-2 focus-visible:ring-ds-text-white/70"
                                        :class="index === active.index ? 'size-[76px] border-ds-brand-default' : 'size-14 border-transparent hover:border-ds-text-white/30'"
                                        :aria-current="index === active.index ? 'true' : undefined"
                                        :aria-label="file.name"
                                        :title="file.name"
                                        @click="goTo(index)"
                                    >
                                        <Icon
                                            :name="kinds[kind].icon"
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
