<script setup lang="ts">
import { resolveMessageAnchorScrollTop, type BridgeMessageAnchor } from './messageAnchors'

defineOptions({ name: 'AgentMessageAnchorRail' })

/** 左侧消息锚点导航属性。 */
const props = defineProps<{
    /** 当前已加载会话中提取的消息锚点。 */
    anchors: readonly BridgeMessageAnchor[]
    /** 消息列表实际滚动视口。 */
    viewport: HTMLElement | null
    /** 当前会话标识，切换会话时清理未完成的滚动修正。 */
    threadId: string
}>()

/** 点击锚点跳转前通知列表容器退出底部自动跟随。 */
const emit = defineEmits<{
    /** 用户主动跳转到指定锚点。 */
    navigate: [anchorId: string]
}>()

/** 国际化文案入口。 */
const { t } = useI18n()
/** 当前在视口内可见的锚点标识集合。 */
const activeIds = ref<string[]>([])
/** 当前悬停或键盘聚焦的锚点标识。 */
const hoveredId = ref('')
/** 当前绑定的滚动视口元素，用于卸载或重绑时解绑监听。 */
let observedViewport: HTMLElement | null = null
/** 合帧计算当前可见锚点，避免高速滚动时重复测量布局。 */
let activeFrame = 0
/** 跳转后等待 content-visibility:auto 落稳的二次对齐定时器。 */
const correctionTimers: ReturnType<typeof setTimeout>[] = []

/** 清理待执行的跳转后校准定时器。 */
function clearCorrectionTimers(): void {
    correctionTimers.splice(0).forEach(timer => clearTimeout(timer))
}

/** 取消当前合帧调度。 */
function cancelActiveFrame(): void {
    if (!activeFrame) return
    cancelAnimationFrame(activeFrame)
    activeFrame = 0
}

/** 按 DOM ID 读取对应消息卡片容器。 */
function resolveAnchorElement(anchorId: string): HTMLElement | null {
    return typeof document === 'undefined' ? null : document.getElementById(anchorId)
}

/** 估算各锚点在当前滚动视口中的激活状态。 */
function updateActiveAnchors(): void {
    activeFrame = 0
    if (!import.meta.client || !props.anchors.length) {
        activeIds.value = []
        return
    }
    const viewport = props.viewport
    const viewportRect = viewport?.getBoundingClientRect()
    const viewportTop = viewportRect?.top ?? 0
    const viewportBottom = viewportRect?.bottom ?? window.innerHeight
    const visible = props.anchors.filter(({ id }) => {
        const rect = resolveAnchorElement(id)?.getBoundingClientRect()
        return rect && rect.bottom > viewportTop + 72 && rect.top < viewportBottom - 72
    })
    if (visible.length) {
        activeIds.value = visible.map(anchor => anchor.id)
        return
    }
    const previous = props.anchors
        .filter(anchor => (resolveAnchorElement(anchor.id)?.getBoundingClientRect().top ?? 1) <= viewportTop + 180)
        .at(-1)
    activeIds.value = previous ? [previous.id] : [props.anchors[0]!.id]
}

/** 合帧调度激活锚点刷新。 */
function scheduleActiveUpdate(): void {
    if (!import.meta.client || activeFrame) return
    activeFrame = requestAnimationFrame(updateActiveAnchors)
}

/** 计算与悬停刻度同款的鱼眼阶梯宽度和激活着色。 */
function tickClass(anchorId: string, index: number) {
    const hoveredIndex = props.anchors.findIndex(anchor => anchor.id === hoveredId.value)
    const distance = Math.abs(index - hoveredIndex)
    const width = hoveredIndex < 0 ? 'w-2.5' : ['w-7', 'w-5', 'w-3.5'][distance] ?? 'w-2.5'
    const active = hoveredId.value ? anchorId === hoveredId.value : activeIds.value.includes(anchorId)
    return [width, active ? 'bg-bridge-accent opacity-100' : 'bg-bridge-muted/45 opacity-70']
}

/** 将目标消息精确滚动到视口顶部偏下位置，并在离屏元素展开后校准一次。 */
function scrollAnchorIntoView(element: HTMLElement, behavior: ScrollBehavior): void {
    const viewport = props.viewport
    if (!viewport) {
        element.scrollIntoView({ block: 'start', behavior })
        return
    }
    const viewportRect = viewport.getBoundingClientRect()
    const elementRect = element.getBoundingClientRect()
    viewport.scrollTo({
        top: resolveMessageAnchorScrollTop(viewport.scrollTop, viewportRect.top, elementRect.top, 20),
        behavior,
    })
}

/** 点击左侧刻度跳转到对应消息。 */
function jumpToAnchor(anchorId: string): void {
    clearCorrectionTimers()
    emit('navigate', anchorId)
    activeIds.value = [anchorId]
    const target = resolveAnchorElement(anchorId)
    if (!target) return
    scrollAnchorIntoView(target, 'smooth')
    ;[220, 440].forEach(delay => {
        correctionTimers.push(setTimeout(() => {
            const settledTarget = resolveAnchorElement(anchorId)
            if (settledTarget) scrollAnchorIntoView(settledTarget, 'auto')
        }, delay))
    })
}

/** 用户手动滚动或触控时立即停止自动对齐校准，避免抢夺视口控制权。 */
function interruptCorrections(): void {
    clearCorrectionTimers()
}

function unbindViewport(element: HTMLElement | null): void {
    if (!element) return
    element.removeEventListener('scroll', scheduleActiveUpdate)
    element.removeEventListener('wheel', interruptCorrections)
    element.removeEventListener('touchstart', interruptCorrections)
    element.removeEventListener('pointerdown', interruptCorrections)
}

function bindViewport(element: HTMLElement | null): void {
    if (!element) return
    element.addEventListener('scroll', scheduleActiveUpdate, { passive: true })
    element.addEventListener('wheel', interruptCorrections, { passive: true })
    element.addEventListener('touchstart', interruptCorrections, { passive: true })
    element.addEventListener('pointerdown', interruptCorrections, { passive: true })
}

watch(() => props.viewport, viewport => {
    unbindViewport(observedViewport)
    observedViewport = viewport
    bindViewport(observedViewport)
    void nextTick(scheduleActiveUpdate)
}, { immediate: true, flush: 'post' })

watch(() => props.anchors.map(anchor => anchor.id).join(','), () => {
    void nextTick(scheduleActiveUpdate)
})

watch(() => props.threadId, () => {
    clearCorrectionTimers()
    hoveredId.value = ''
})

onMounted(() => {
    scheduleActiveUpdate()
    window.addEventListener('resize', scheduleActiveUpdate, { passive: true })
})

onBeforeUnmount(() => {
    clearCorrectionTimers()
    cancelActiveFrame()
    unbindViewport(observedViewport)
    observedViewport = null
    window.removeEventListener('resize', scheduleActiveUpdate)
})
</script>

<template>
    <nav
        v-if="anchors.length >= 2"
        class="pointer-events-none absolute inset-y-4 left-2.5 z-20 hidden w-10 flex-col items-start justify-center @[864px]:flex"
        :aria-label="t('bridge.conversation.anchorNav')"
    >
        <div
            class="pointer-events-auto flex max-h-[70%] flex-col items-start py-2"
            @mouseleave="hoveredId = ''"
        >
            <button
                v-for="(anchor, index) in anchors"
                :key="anchor.id"
                type="button"
                class="group relative flex w-10 items-center justify-start pl-1 outline-none"
                :class="anchors.length > 28 ? 'h-3' : 'h-4'"
                :data-message-anchor="anchor.id"
                :aria-label="t('bridge.conversation.jumpToMessage', { title: anchor.title })"
                :title="anchor.title"
                @mouseenter="hoveredId = anchor.id"
                @focus="hoveredId = anchor.id"
                @blur="hoveredId = ''"
                @click="jumpToAnchor(anchor.id)"
            >
                <span
                    class="h-0.5 rounded-full transition-[width,opacity,background-color] duration-150 motion-reduce:transition-none"
                    :class="tickClass(anchor.id, index)"
                />
                <span
                    class="pointer-events-none absolute left-10 top-1/2 z-30 hidden max-w-64 -translate-y-1/2 truncate whitespace-nowrap rounded-xl border border-bridge-border bg-popover/95 px-2.5 py-1 text-xs font-medium text-bridge-ink shadow-md group-hover:block group-focus-visible:block"
                >
                    {{ anchor.title }}
                </span>
            </button>
        </div>
    </nav>
</template>
