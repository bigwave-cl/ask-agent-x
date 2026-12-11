<script setup lang="ts">
import type { FilePreviewItem } from '@/components/common/file-preview/index.vue'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { getFilePreviewKind, useFilePreview } from '@/composables/useFilePreview'
import { useFilePreviewOverlay } from '@/composables/useFilePreviewOverlay'
import { useVideoThumbnailQueue } from '@/composables/useVideoThumbnailQueue'
import { formatPreviewFileSize, getPreviewFileFormatLabel, resolvePreviewFileIcon } from '@/lib/filePreviewMeta'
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
/** 批量示例一次生成的文件总数，用于验证底部缩略图虚拟列表能力。 */
const bulkSampleCount = 200
/** 是否开启全屏预览底部缩略图虚拟列表。 */
const virtualThumbnail = ref(false)
/** 独立下载入口。 */
const { download } = useFilePreview()
/** 基于 componentMount 按需动态挂载的全屏文件预览弹层入口。 */
const previewOverlay = useFilePreviewOverlay()
/** 视频封面异步裁切队列，默认同时活跃 3 个 Worker 任务。 */
const videoThumbnailQueue = useVideoThumbnailQueue({ maxConcurrency: 3 })
/** 打开全屏预览时捕获的文件 ID 快照，结合 thumbnailUrlsById 实时派生封面。 */
const capturedPreviewEntries = shallowRef<readonly DemoPreviewFileItem[]>([])
/** 供动态预览弹层响应式读取的文件组列表。 */
const previewItems = computed<FilePreviewItem[]>(() => capturedPreviewEntries.value.map(entry => ({
    id: String(entry.id),
    name: entry.file.name,
    kind: entry.kind,
    size: entry.file.size,
    file: entry.file,
    thumbnailUrl: thumbnailUrlsById.value[entry.id],
})))
/** 显示无法开始预览或下载的提示。 */
const toast = useToast()
/** 每种附件在列表中的中文标签。 */
const kindLabels = {
    image: '图片',
    video: '视频',
    audio: '音频',
    file: '文件',
} satisfies Record<ReturnType<typeof getFilePreviewKind>, string>
/** 预览弹层与视频封面裁切队列的最小示例。 */
const usageCode = [
    'const previewOverlay = useFilePreviewOverlay() // 基于 componentMount 动态按需挂载',
    'const thumbnailQueue = useVideoThumbnailQueue({ maxConcurrency: 3 })',
    'const coverBlob = await thumbnailQueue.enqueue(videoFile) // Worker 异步裁切封面',
    'previewOverlay.open({ items, startIndex, virtualThumbnail: true }) // 数量较大时可开启底部导航虚拟列表',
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

/**
 * 将本地 File 数组追加至示例列表，并统一触发缩略图与视频封面队列预处理。
 * @param incoming 新增的本地文件列表。
 */
function appendFiles(incoming: readonly File[]): void {
    if (!incoming.length) return
    const selected = incoming.map(file => ({
        id: ++nextFileId,
        file,
        kind: getFilePreviewKind(file),
    }))
    files.value = [...files.value, ...selected]
    prepareItemThumbnails(selected)
}

/**
 * 构造带序号标识的轻量示例 SVG 图片文件，便于在虚拟列表中识别每项位置。
 * @param serial 1 起始的显示序号。
 * @param label 三位补零标签。
 * @returns 轻量 SVG 本地文件对象。
 */
function createNumberedSampleImageFile(serial: number, label: string): File {
    const hue = (serial * 37) % 360
    const svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">',
        `<rect width="320" height="200" rx="20" fill="hsl(${hue} 58% 24%)"/>`,
        `<circle cx="268" cy="48" r="28" fill="hsl(${(hue + 48) % 360} 75% 60% / 0.35)"/>`,
        `<text x="160" y="112" text-anchor="middle" font-family="ui-monospace, monospace" font-size="44" font-weight="700" fill="#ffffff">#${label}</text>`,
        '</svg>',
    ].join('')
    return new File([svg], `sample-${label}.svg`, { type: 'image/svg+xml' })
}

/**
 * 一键生成 200 个混合示例文件并默认开启底部缩略图虚拟列表，便于验证大数量预览。
 * @param count 生成的示例文件数量，默认 200。
 */
function populateBulkSampleFiles(count = bulkSampleCount): void {
    const startOffset = files.value.length
    const ordinaryFormats = [
        { ext: 'md', mime: 'text/markdown', body: (label: string) => `# 示例文档 #${label}\n\n用于验证大量文件组下的底部导航虚拟列表能力。\n` },
        { ext: 'json', mime: 'application/json', body: (label: string) => `{\n  "index": "${label}",\n  "virtualThumbnail": true\n}\n` },
        { ext: 'pdf', mime: 'application/pdf', body: (label: string) => `%PDF-1.4\n% Sample document #${label}\n` },
        { ext: 'txt', mime: 'text/plain', body: (label: string) => `纯文本示例文件 #${label}\n` },
    ] as const

    const generated: File[] = []
    for (let i = 1; i <= count; i += 1) {
        const serial = startOffset + i
        const label = String(serial).padStart(3, '0')
        if (i % 4 === 0) {
            const spec = ordinaryFormats[Math.floor(i / 4) % ordinaryFormats.length]!
            generated.push(new File([spec.body(label)], `doc-${label}.${spec.ext}`, { type: spec.mime }))
        }
        else {
            generated.push(createNumberedSampleImageFile(serial, label))
        }
    }

    virtualThumbnail.value = true
    appendFiles(generated)
}

/** 保存用户本次选择的本地文件，并异步触发视频封面裁切。 */
function selectFiles(event: Event): void {
    const target = event.currentTarget as HTMLInputElement
    const incoming = Array.from(target.files ?? [])
    target.value = ''
    appendFiles(incoming)
}

/** 移除单个列表文件，并取消其未完成的封面裁切任务。 */
function removeFile(id: number): void {
    releaseItemThumbnail(id)
    files.value = files.value.filter(item => item.id !== id)
}

/** 清空当前附件列表，并释放全部封面对象 URL 与未完成任务。 */
function clearFiles(): void {
    previewOverlay.close()
    capturedPreviewEntries.value = []
    for (const item of files.value) releaseItemThumbnail(item.id)
    files.value = []
}

/** 调整视频封面裁切队列的最大活跃并发数。 */
function updateConcurrency(limit: number): void {
    videoThumbnailQueue.setMaxConcurrency(limit)
}

/** 从当前附件列表中点击的文件动态挂载打开全屏组预览。 */
function openPreview(index: number, event: MouseEvent): void {
    if (!files.value.length) return
    capturedPreviewEntries.value = [...files.value]
    previewOverlay.open({
        items: previewItems,
        startIndex: index,
        virtualThumbnail,
        trigger: event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined,
        onAnimatingChange: animating => {
            if (animating) videoThumbnailQueue.pause()
            else videoThumbnailQueue.resume()
        },
        onDownloadError: () => {
            toast.error('无法下载此文件。')
        },
    })
}

/** 下载选中的原始文件。 */
function downloadFile(file: File): void {
    if (!download(file)) toast.error('无法下载此文件。')
}

watch(isOpen, opened => {
    if (!opened) {
        previewOverlay.close()
        videoThumbnailQueue.resume()
    }
})

onBeforeUnmount(() => {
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
                        variant="outline"
                        :size="36"
                        @click="populateBulkSampleFiles()"
                    >
                        生成 {{ bulkSampleCount }} 项示例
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
                    <label class="flex cursor-pointer items-center gap-2 rounded-xl border bg-card/70 px-3 py-1.5 text-xs text-muted-foreground">
                        <span>底部导航虚拟列表</span>
                        <Switch
                            v-model="virtualThumbnail"
                            size="sm"
                            aria-label="底部导航虚拟列表"
                        />
                    </label>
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
                class="grid max-h-[420px] gap-2 overflow-y-auto pr-1"
                aria-label="附件"
            >
                <li
                    v-for="({ id, file, kind }, index) in files"
                    :key="id"
                    class="flex items-center gap-3 rounded-xl border bg-card p-3"
                >
                    <div class="relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                        <Icon
                            :name="resolvePreviewFileIcon(file.name, kind)"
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
                            {{ kindLabels[kind] }}
                            <template v-if="kind === 'file'">
                                · {{ getPreviewFileFormatLabel(file.name) }} · {{ formatPreviewFileSize(file.size) }}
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
                        @click="openPreview(index, $event)"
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
        </article>
    </DemoSection>
</template>
