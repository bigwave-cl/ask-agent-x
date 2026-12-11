import { computed, getCurrentScope, onScopeDispose, readonly, ref, type Ref } from 'vue'

/** 滑动手势触发的切换方向：-1 表示上一项，1 表示下一项。 */
export type HorizontalSwipeDirection = -1 | 1

/** 横向滑动手势控制器的配置项（参考 Swiper 轨道位移、阻尼与吸附模型）。 */
export interface HorizontalSwipeOptions {
    /** 当前是否允许响应左右滑动，默认开启。 */
    enabled?: () => boolean
    /** 是否存在上一项，用于首项向右滑时施加边界阻尼。 */
    canMovePrev?: () => boolean
    /** 是否存在下一项，用于末项向左滑时施加边界阻尼。 */
    canMoveNext?: () => boolean
    /** 滑动吸附动画完成后触发实际切换回调。 */
    onSwipe: (direction: HorizontalSwipeDirection) => void
    /** 获取当前舞台可视宽度（像素），用于计算滑行目标距离。 */
    getViewportWidth?: () => number
    /** 相邻滑块之间的间距（像素），对应 Swiper 的 spaceBetween，默认 24。 */
    slideGap?: number
    /** 判定进入水平拖拽的最小位移（像素），默认 8。 */
    activationDistance?: number
    /** 触发切换所需的视口宽度比例（0 到 1），默认 0.22。 */
    commitRatio?: number
    /** 松手触发切换的最小位移下限（像素），默认 56。 */
    commitDistance?: number
    /** 快速轻扫触发切换的最小位移（像素），默认 20。 */
    flickDistance?: number
    /** 快速轻扫触发切换的最小瞬时速度（像素/毫秒），默认 0.32。 */
    flickVelocity?: number
    /** 触控板或横向滚轮触发单次切换的累计位移阈值（像素），默认 52。 */
    wheelThreshold?: number
    /** 触控板单次切换后的惯性冷却时长（毫秒），默认 360。 */
    wheelCooldownMs?: number
    /** 触控板连续滚动判定为同一次手势的空闲重置间隔（毫秒），默认 140。 */
    wheelIdleResetMs?: number
    /** 松手吸附与切页过渡时长（毫秒），默认 300。 */
    transitionDurationMs?: number
}

/** 用于计算释放瞬时速度的采样点。 */
interface VelocitySample {
    /** 当前横坐标（像素）。 */
    x: number
    /** 采样时间戳（毫秒）。 */
    time: number
}

/** 正在追踪中的单指/单键指针拖拽快照。 */
interface ActivePointerDrag {
    /** 当前追踪的指针编号。 */
    pointerId: number
    /** 按下时的横坐标。 */
    startX: number
    /** 按下时的纵坐标。 */
    startY: number
    /** 方向锁定状态：未锁定、水平接管或垂直放行。 */
    axis: 'pending' | 'horizontal' | 'vertical'
    /** 捕获指针的容器节点。 */
    target: HTMLElement | null
    /** 最近一段时间的位移采样，用于计算松手瞬时速度。 */
    samples: VelocitySample[]
}

/** 默认相邻滑块间距（像素）。 */
const defaultSlideGap = 24
/** 默认进入水平拖拽的最小位移（像素）。 */
const defaultActivationDistance = 8
/** 默认按视口比例触发切页的阈值。 */
const defaultCommitRatio = 0.22
/** 默认松手触发切换的最小位移（像素）。 */
const defaultCommitDistance = 56
/** 默认快速轻扫触发切换的最小位移（像素）。 */
const defaultFlickDistance = 20
/** 默认快速轻扫触发切换的最小瞬时速度（像素/毫秒）。 */
const defaultFlickVelocity = 0.32
/** 默认触控板横向滚动触发切换的累计阈值（像素）。 */
const defaultWheelThreshold = 52
/** 默认触控板切换后的惯性冷却时长（毫秒）。 */
const defaultWheelCooldownMs = 360
/** 默认触控板两次滚动间隔超过该值后重置累计值（毫秒）。 */
const defaultWheelIdleResetMs = 140
/** 默认滑行吸附动画时长（毫秒）。 */
const defaultTransitionDurationMs = 300
/** 瞬时速度计算的采样窗口时长（毫秒）。 */
const velocityWindowMs = 90
/** 首尾越界拖拽的基础阻尼系数。 */
const edgeResistanceRatio = 0.36
/** 无法测量视口宽度时的兜底宽度（像素）。 */
const fallbackViewportWidth = 640
/** 不应被滑动手势接管的原生媒体与交互元素选择器。 */
const nativeInteractiveSelector = 'video, audio, button, a, input, textarea, select, [role="slider"], [contenteditable="true"], [data-swipe-ignore]'

/** 判断系统是否开启了减少动态效果偏好。 */
function prefersReducedMotion(): boolean {
    return typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 判断事件目标是否位于原生媒体或交互控件内部，避免抢占视频进度条等原生操作。 */
function isInsideNativeInteractive(target: EventTarget | null): boolean {
    if (typeof Element === 'undefined' || !(target instanceof Element)) return false
    return Boolean(target.closest(nativeInteractiveSelector))
}

/** 判断事件起点是否应完全放行给浏览器原生控件。 */
function shouldIgnorePointerStart(event: PointerEvent): boolean {
    if (event.defaultPrevented) return true
    if (event.pointerType === 'mouse' && event.button !== 0) return true
    return isInsideNativeInteractive(event.target)
}

/** 判断目标是否处于真正允许滚动且尚未滚到尽头的原生横向滚动容器内。 */
function hasScrollableHorizontalAncestor(target: EventTarget | null, currentTarget: EventTarget | null, deltaX: number): boolean {
    if (typeof Element === 'undefined' || typeof getComputedStyle !== 'function' || !(target instanceof Element)) return false
    let node: Element | null = target
    while (node && node !== currentTarget) {
        const overflowX = getComputedStyle(node).overflowX
        const isScrollable = overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay'
        if (isScrollable && node.scrollWidth > node.clientWidth + 1) {
            const canScrollRight = deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1
            const canScrollLeft = deltaX < 0 && node.scrollLeft > 1
            if (canScrollRight || canScrollLeft) return true
        }
        node = node.parentElement
    }
    return false
}

/** 判断滚轮事件是否应放行给原生媒体控件或独立横向滚动子区域。 */
function shouldIgnoreWheelTarget(event: WheelEvent): boolean {
    if (event.defaultPrevented) return true
    if (isInsideNativeInteractive(event.target)) return true
    return hasScrollableHorizontalAncestor(event.target, event.currentTarget, event.deltaX)
}

/** 参考 Swiper 的非线性越界阻尼曲线：拉得越远阻力越大，避免生硬截断。 */
function applyEdgeResistance(distance: number, viewportWidth: number): number {
    const abs = Math.abs(distance)
    const damped = (abs * edgeResistanceRatio) / (1 + abs / Math.max(240, viewportWidth))
    return Math.sign(distance) * damped
}

/** 根据最近时间窗口内的采样点计算释放瞬时速度（像素/毫秒）。 */
function computeInstantVelocity(samples: readonly VelocitySample[]): number {
    if (samples.length < 2) return 0
    const latest = samples[samples.length - 1]!
    let anchor: VelocitySample | null = null
    for (let i = samples.length - 2; i >= 0; i -= 1) {
        const candidate = samples[i]!
        if (latest.time - candidate.time > velocityWindowMs) break
        anchor = candidate
    }
    if (!anchor) anchor = samples[samples.length - 2]!
    const elapsed = latest.time - anchor.time
    if (elapsed <= 0) return 0
    return (latest.x - anchor.x) / elapsed
}

/**
 * 提供参考 Swiper 轨道物理模型的左右滑动切换能力：
 * 支持跟手拖拽、非线性边界阻尼、瞬时速度轻扫、松手平滑滑完剩余距离后再静默归位，以及触控板防连跳。
 *
 * @param options 启用条件、边界状态、视口宽度测量与切换回调配置。
 * @returns 轨道样式、状态、事件处理器、编程式平滑切页方法与重置方法。
 */
export function useHorizontalSwipe(options: HorizontalSwipeOptions): {
    /** 当前轨道水平偏移量（像素），静止时为 0。 */
    offsetX: Readonly<Ref<number>>
    /** 当前是否处于水平拖拽中。 */
    isDragging: Readonly<Ref<boolean>>
    /** 当前是否正在执行松手吸附或切页过渡动画。 */
    isAnimating: Readonly<Ref<boolean>>
    /** 正在执行的切页动画目标方向（-1 上一项 / 1 下一项），用于在动画起步瞬间同步外部导航。 */
    pendingDirection: Readonly<Ref<HorizontalSwipeDirection | null>>
    /** 绑定到三槽位水平轨道的 transform 与 transition 样式。 */
    trackStyle: Readonly<Ref<Record<string, string>>>
    /** 编程式触发平滑滑动切页（供左右按钮、方向键或触控板复用）。 */
    swipeTo: (direction: HorizontalSwipeDirection) => boolean
    /** 指针按下处理器。 */
    onPointerDown: (event: PointerEvent) => void
    /** 指针移动处理器。 */
    onPointerMove: (event: PointerEvent) => void
    /** 指针抬起处理器。 */
    onPointerUp: (event: PointerEvent) => void
    /** 指针取消处理器。 */
    onPointerCancel: (event: PointerEvent) => void
    /** 触控板/横向滚轮处理器。 */
    onWheel: (event: WheelEvent) => void
    /** 主动重置当前拖拽、动画与滚轮累计状态。 */
    reset: () => void
} {
    /** 相邻滑块间距（像素）。 */
    const slideGap = options.slideGap ?? defaultSlideGap
    /** 进入水平拖拽的最小位移阈值。 */
    const activationDistance = options.activationDistance ?? defaultActivationDistance
    /** 按视口比例触发切页的阈值。 */
    const commitRatio = options.commitRatio ?? defaultCommitRatio
    /** 松手切换的最小位移下限。 */
    const commitDistance = options.commitDistance ?? defaultCommitDistance
    /** 快速轻扫的最小位移阈值。 */
    const flickDistance = options.flickDistance ?? defaultFlickDistance
    /** 快速轻扫的最小瞬时速度阈值。 */
    const flickVelocity = options.flickVelocity ?? defaultFlickVelocity
    /** 触控板切换的累计横向阈值。 */
    const wheelThreshold = options.wheelThreshold ?? defaultWheelThreshold
    /** 触控板切换后的冷却时长。 */
    const wheelCooldownMs = options.wheelCooldownMs ?? defaultWheelCooldownMs
    /** 触控板手势空闲重置时长。 */
    const wheelIdleResetMs = options.wheelIdleResetMs ?? defaultWheelIdleResetMs
    /** 吸附与切页动画时长。 */
    const transitionDurationMs = options.transitionDurationMs ?? defaultTransitionDurationMs

    /** 当前轨道水平偏移（像素）。 */
    const offsetX = ref(0)
    /** 当前是否已锁定为水平拖拽状态。 */
    const isDragging = ref(false)
    /** 当前是否处于吸附或切页过渡动画中。 */
    const isAnimating = ref(false)
    /** 当前活跃的指针拖拽记录。 */
    let activeDrag: ActivePointerDrag | null = null
    /** 正在滑行动画中等待提交的切换方向，用于动画起步瞬间同步外部导航。 */
    const pendingSwipeDirection = ref<HorizontalSwipeDirection | null>(null)
    /** 吸附/切页动画完成后的结算计时器。 */
    let animationTimer: ReturnType<typeof setTimeout> | undefined
    /** 触控板累计横向滚动量。 */
    let wheelDeltaAccumulator = 0
    /** 上次触控板触发切换的时间戳。 */
    let lastWheelSwipeAt = 0
    /** 触控板空闲重置计时器。 */
    let wheelIdleTimer: ReturnType<typeof setTimeout> | undefined

    /** 三槽位轨道的 transform 与 transition 样式，拖拽与静默归位时禁用过渡。 */
    const trackStyle = computed<Record<string, string>>(() => ({
        transform: `translate3d(${offsetX.value}px, 0, 0)`,
        transition: isAnimating.value
            ? `transform ${transitionDurationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`
            : 'none',
    }))

    /** 检查当前是否允许触发滑动手势。 */
    function isEnabled(): boolean {
        return options.enabled ? options.enabled() : true
    }

    /** 检查指定方向是否存在可切换目标。 */
    function canMove(direction: HorizontalSwipeDirection): boolean {
        if (direction === -1) return options.canMovePrev ? options.canMovePrev() : true
        return options.canMoveNext ? options.canMoveNext() : true
    }

    /** 测量单页滑动距离（视口宽度 + 相邻间距）。 */
    function getSlideStep(): number {
        const width = options.getViewportWidth?.()
        const viewportWidth = typeof width === 'number' && width > 0 ? width : fallbackViewportWidth
        return viewportWidth + slideGap
    }

    /** 清理动画计时器。 */
    function clearAnimationTimer(): void {
        if (animationTimer) {
            clearTimeout(animationTimer)
            animationTimer = undefined
        }
    }

    /** 立即结算正在进行中的切页动画，保证快速连续操作不丢步。 */
    function settlePendingAnimation(): void {
        clearAnimationTimer()
        const direction = pendingSwipeDirection.value
        pendingSwipeDirection.value = null
        isAnimating.value = false
        offsetX.value = 0
        if (direction) options.onSwipe(direction)
    }

    /** 释放指针捕获并结束当前拖拽追踪（不修改轨道偏移）。 */
    function releaseDragTracking(): void {
        if (activeDrag?.target && typeof activeDrag.target.releasePointerCapture === 'function') {
            try {
                if (activeDrag.target.hasPointerCapture?.(activeDrag.pointerId)) {
                    activeDrag.target.releasePointerCapture(activeDrag.pointerId)
                }
            }
            catch {
                // 节点已卸载或指针已自动释放时忽略
            }
        }
        activeDrag = null
        isDragging.value = false
    }

    /** 清理触控板累计状态与计时器。 */
    function clearWheelState(): void {
        wheelDeltaAccumulator = 0
        if (wheelIdleTimer) {
            clearTimeout(wheelIdleTimer)
            wheelIdleTimer = undefined
        }
    }

    /** 启动轨道平滑过渡动画，在动画结束后静默归位并提交切换。 */
    function animateTo(targetOffset: number, commitDirection: HorizontalSwipeDirection | null): void {
        clearAnimationTimer()
        if (prefersReducedMotion() || transitionDurationMs <= 0) {
            pendingSwipeDirection.value = null
            isAnimating.value = false
            offsetX.value = 0
            if (commitDirection) options.onSwipe(commitDirection)
            return
        }

        pendingSwipeDirection.value = commitDirection
        isAnimating.value = true
        offsetX.value = targetOffset
        animationTimer = setTimeout(() => {
            settlePendingAnimation()
        }, transitionDurationMs)
    }

    /**
     * 以与手势一致的平滑轨道动画切换到上一项或下一项。
     * @param direction -1 表示上一项，1 表示下一项。
     * @returns 目标方向可切换并已启动动画时返回 true。
     */
    function swipeTo(direction: HorizontalSwipeDirection): boolean {
        if (!isEnabled()) return false
        if (pendingSwipeDirection.value) settlePendingAnimation()
        if (!canMove(direction)) return false

        releaseDragTracking()
        const targetOffset = -direction * getSlideStep()
        animateTo(targetOffset, direction)
        return true
    }

    /** 重置全部手势、动画与滚轮状态，适合在外部切换媒体或关闭弹层时调用。 */
    function reset(): void {
        releaseDragTracking()
        clearAnimationTimer()
        pendingSwipeDirection.value = null
        isAnimating.value = false
        offsetX.value = 0
        clearWheelState()
    }

    /** 记录按下起点；若上一轮动画仍在进行则先平滑结算。 */
    function onPointerDown(event: PointerEvent): void {
        if (!isEnabled() || !event.isPrimary || activeDrag || shouldIgnorePointerStart(event)) return
        if (pendingSwipeDirection.value || isAnimating.value) settlePendingAnimation()

        const now = Date.now()
        activeDrag = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            axis: 'pending',
            target: typeof HTMLElement !== 'undefined' && event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            samples: [{ x: event.clientX, time: now }],
        }
    }

    /** 根据位移方向锁定水平拖拽，并实时更新轨道偏移与非线性边界阻尼。 */
    function onPointerMove(event: PointerEvent): void {
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return
        if (!isEnabled()) {
            reset()
            return
        }

        const dx = event.clientX - activeDrag.startX
        const dy = event.clientY - activeDrag.startY
        const absX = Math.abs(dx)
        const absY = Math.abs(dy)

        if (activeDrag.axis === 'pending') {
            if (absX < activationDistance && absY < activationDistance) return
            if (absY >= absX) {
                activeDrag.axis = 'vertical'
                return
            }
            activeDrag.axis = 'horizontal'
            isDragging.value = true
            isAnimating.value = false
            try {
                activeDrag.target?.setPointerCapture?.(activeDrag.pointerId)
            }
            catch {
                // 合成事件或不支持 pointer capture 的宿主跳过捕获
            }
        }

        if (activeDrag.axis !== 'horizontal') return

        event.preventDefault()
        const now = Date.now()
        activeDrag.samples.push({ x: event.clientX, time: now })
        if (activeDrag.samples.length > 6) activeDrag.samples.shift()

        const direction: HorizontalSwipeDirection = dx < 0 ? 1 : -1
        const viewportWidth = getSlideStep() - slideGap
        offsetX.value = canMove(direction) ? dx : applyEdgeResistance(dx, viewportWidth)
    }

    /** 在指针抬起时依据位移比例或瞬时速度决定平滑滑入目标页或回弹归位。 */
    function onPointerUp(event: PointerEvent): void {
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return
        const drag = activeDrag
        const dx = event.clientX - drag.startX
        const now = Date.now()
        drag.samples.push({ x: event.clientX, time: now })
        const velocity = computeInstantVelocity(drag.samples)

        releaseDragTracking()
        if (drag.axis !== 'horizontal' || !isEnabled()) {
            offsetX.value = 0
            return
        }

        const direction: HorizontalSwipeDirection = dx < 0 ? 1 : -1
        const step = getSlideStep()
        const viewportWidth = step - slideGap
        const dynamicCommitDistance = Math.max(commitDistance, viewportWidth * commitRatio)
        const matchesFlickDirection = velocity !== 0 && Math.sign(velocity) === Math.sign(dx)
        const shouldCommit = Math.abs(dx) >= dynamicCommitDistance
          || (Math.abs(dx) >= flickDistance && matchesFlickDirection && Math.abs(velocity) >= flickVelocity)

        if (shouldCommit && canMove(direction)) {
            animateTo(-direction * step, direction)
            return
        }

        /** 未达切页阈值或已处首尾边界时，平滑回弹至原位。 */
        animateTo(0, null)
    }

    /** 指针被系统打断时平滑回弹并清理拖拽状态。 */
    function onPointerCancel(event: PointerEvent): void {
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return
        const wasHorizontal = activeDrag.axis === 'horizontal'
        releaseDragTracking()
        if (wasHorizontal) animateTo(0, null)
        else offsetX.value = 0
    }

    /** 响应触控板或鼠标横向滚轮滑动，以平滑轨道动画切换并防止惯性连跳。 */
    function onWheel(event: WheelEvent): void {
        if (!isEnabled() || event.ctrlKey || shouldIgnoreWheelTarget(event)) return

        const absX = Math.abs(event.deltaX)
        const absY = Math.abs(event.deltaY)
        if (absX < 2 || absX <= absY * 1.2) return

        /** 阻止浏览器将触控板左右滑误判为前进/后退历史导航。 */
        event.preventDefault()

        if (wheelIdleTimer) clearTimeout(wheelIdleTimer)
        wheelIdleTimer = setTimeout(() => {
            wheelDeltaAccumulator = 0
            wheelIdleTimer = undefined
        }, wheelIdleResetMs)

        const now = Date.now()
        if (now - lastWheelSwipeAt < wheelCooldownMs) return

        /** 方向反转时清零旧方向累计量，避免反向滑动延迟响应。 */
        if (wheelDeltaAccumulator !== 0 && Math.sign(wheelDeltaAccumulator) !== Math.sign(event.deltaX)) {
            wheelDeltaAccumulator = 0
        }
        wheelDeltaAccumulator += event.deltaX

        if (Math.abs(wheelDeltaAccumulator) < wheelThreshold) return

        const direction: HorizontalSwipeDirection = wheelDeltaAccumulator > 0 ? 1 : -1
        wheelDeltaAccumulator = 0
        lastWheelSwipeAt = now
        swipeTo(direction)
    }

    if (getCurrentScope()) onScopeDispose(reset)

    return {
        offsetX: readonly(offsetX),
        isDragging: readonly(isDragging),
        isAnimating: readonly(isAnimating),
        pendingDirection: readonly(pendingSwipeDirection),
        trackStyle: readonly(trackStyle),
        swipeTo,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel,
        onWheel,
        reset,
    }
}
