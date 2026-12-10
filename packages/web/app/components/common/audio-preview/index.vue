<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'

/** 播放器的操作名称与失败提示由调用方提供。 */
interface AudioPreviewLabels {
    /** 播放按钮名称。 */
    play: string
    /** 暂停按钮名称。 */
    pause: string
    /** 进度滑块名称。 */
    seek: string
    /** 浏览器无法播放音频时的提示。 */
    error: string
}

/** 当前音频地址与本地化文案。 */
const props = defineProps<{
    /** 浏览器可播放的音频地址。 */
    src: string
    /** 无障碍操作名称与失败提示。 */
    labels: AudioPreviewLabels
}>()

/** 装饰性波形，着色区域映射实际播放进度。 */
const bars = [20, 36, 29, 47, 68, 54, 81, 61, 92, 76, 46, 68, 83, 58, 36, 46, 71, 90, 69, 53, 78, 88, 59, 39, 58, 77, 62, 44, 30, 41, 25, 18]
/** 当前音频元素，源切换时替换。 */
const media = useTemplateRef<HTMLAudioElement>('media')
/** 当前播放位置，单位为秒。 */
const elapsed = ref(0)
/** 当前音频的有限时长，单位为秒。 */
const duration = ref(0)
/** 浏览器确认的播放状态。 */
const playing = ref(false)
/** 音频加载或播放失败时展示文案。 */
const failed = ref(false)
/** 读取或跳转到的时间对应的进度比例。 */
const progress = computed(() => duration.value ? Math.min(1, elapsed.value / duration.value) : 0)

/** 将秒数显示为分秒，时长超过一小时后补充小时。 */
function formatTime(seconds: number): string {
    /** 取整后的播放时间。 */
    const total = Math.floor(seconds)
    /** 播放时间的小时部分。 */
    const hours = Math.floor(total / 3600)
    /** 播放时间的分钟部分。 */
    const minutes = Math.floor(total / 60) % 60
    /** 两位秒数保持时间栏宽度稳定。 */
    const remainder = String(total % 60).padStart(2, '0')
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`
}

/** 同步浏览器媒体状态，忽略已经切换掉的元素事件。 */
function syncMedia(event: Event): void {
    /** 媒体事件必须属于当前源。 */
    const target = media.value
    if (!target || event.currentTarget !== target) return

    duration.value = Number.isFinite(target.duration) ? target.duration : 0
    elapsed.value = target.currentTime
    playing.value = !target.paused && !target.ended
    if (target.error) failed.value = true
}

/** 由用户操作播放或暂停，丢弃旧媒体的异步错误。 */
async function togglePlayback(): Promise<void> {
    /** 固定此操作触发时的音频与源。 */
    const target = media.value
    const source = props.src
    if (!target || !source) return
    if (!target.paused) {
        target.pause()
        return
    }

    try {
        failed.value = false
        await target.play()
    }
    catch (error) {
        if (target === media.value && source === props.src && !(error instanceof DOMException && error.name === 'AbortError')) {
            failed.value = true
        }
    }
}

/** 用原生滑块的输入更新媒体播放位置，支持鼠标、触屏和方向键。 */
function seek(event: Event): void {
    if (!media.value || !duration.value) return
    /** 滑块使用 0 到 1000 的值，保持短音频也能精细定位。 */
    const position = (event.currentTarget as HTMLInputElement).valueAsNumber / 1000
    media.value.currentTime = position * duration.value
    elapsed.value = media.value.currentTime
}

/** 释放旧元素的播放与媒体加载资源，地址归调用方管理。 */
function release(target: HTMLAudioElement | null): void {
    if (!target) return
    target.pause()
    target.removeAttribute('src')
    target.load()
}

watch(() => props.src, () => {
    elapsed.value = 0
    duration.value = 0
    playing.value = false
    failed.value = false
}, { flush: 'sync' })

watch(media, (_, previous) => release(previous), { flush: 'post' })
onBeforeUnmount(() => release(media.value))
</script>

<template>
    <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 rounded-xl border bg-muted/35 p-4">
        <audio
            :key="props.src"
            ref="media"
            :src="props.src"
            hidden
            preload="metadata"
            @loadedmetadata="syncMedia"
            @durationchange="syncMedia"
            @timeupdate="syncMedia"
            @seeked="syncMedia"
            @play="syncMedia"
            @pause="syncMedia"
            @ended="syncMedia"
            @error="syncMedia"
        />
        <Button
            type="button"
            size="icon"
            class="row-span-2 size-11 rounded-full"
            :disabled="!props.src"
            :aria-label="playing ? props.labels.pause : props.labels.play"
            @click="togglePlayback"
        >
            <Icon
                :name="playing ? 'askx-actions:pause' : 'askx-actions:play'"
                aria-hidden="true"
            />
        </Button>
        <div class="relative flex h-10 min-w-0 rounded-md px-0.5 focus-within:ring-2 focus-within:ring-ring">
            <div
                aria-hidden="true"
                class="flex w-full items-center gap-0.5"
            >
                <span
                    v-for="(height, index) in bars"
                    :key="index"
                    class="min-w-0 flex-1 rounded-full"
                    :class="(index + 0.5) / bars.length <= progress ? 'bg-primary' : 'bg-muted-foreground/35'"
                    :style="{ height: `${height}%` }"
                />
            </div>
            <input
                type="range"
                min="0"
                max="1000"
                step="1"
                :value="Math.round(progress * 1000)"
                :disabled="!duration"
                :aria-label="props.labels.seek"
                :aria-valuetext="`${formatTime(elapsed)} / ${formatTime(duration)}`"
                class="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
                @input="seek"
            >
        </div>
        <div
            aria-hidden="true"
            class="flex justify-between gap-4 font-mono text-xs text-muted-foreground tabular-nums"
        >
            <span>{{ formatTime(elapsed) }}</span>
            <span>{{ formatTime(duration) }}</span>
        </div>
        <p
            v-if="failed"
            role="status"
            class="col-start-2 text-sm text-destructive"
        >
            {{ props.labels.error }}
        </p>
    </div>
</template>
