import { afterEach, describe, expect, it, vi } from 'vitest'
import { useHorizontalSwipe } from './useHorizontalSwipe'

/** 构造最小可用的 PointerEvent 模拟对象。 */
function createPointerEvent(overrides: Partial<PointerEvent> = {}): PointerEvent {
    return {
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
        isPrimary: true,
        clientX: 0,
        clientY: 0,
        target: null,
        currentTarget: null,
        preventDefault: vi.fn(),
        ...overrides,
    } as unknown as PointerEvent
}

/** 构造最小可用的 WheelEvent 模拟对象。 */
function createWheelEvent(overrides: Partial<WheelEvent> = {}): WheelEvent {
    return {
        deltaX: 0,
        deltaY: 0,
        ctrlKey: false,
        target: null,
        preventDefault: vi.fn(),
        ...overrides,
    } as unknown as WheelEvent
}

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('useHorizontalSwipe', () => {
    it('tracks horizontal drag, animates the remaining slide distance on release, then commits swipe and resets', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'))
        /** 记录触发的切换方向序列。 */
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            getViewportWidth: () => 500,
            slideGap: 24,
            transitionDurationMs: 300,
            onSwipe,
        })

        /** 向左拖拽超过视口比例阈值（500 * 0.22 = 110px）。 */
        swipe.onPointerDown(createPointerEvent({ clientX: 300, clientY: 100 }))
        vi.advanceTimersByTime(100)
        swipe.onPointerMove(createPointerEvent({ clientX: 160, clientY: 104 }))
        expect(swipe.isDragging.value).toBe(true)
        expect(swipe.isAnimating.value).toBe(false)
        expect(swipe.offsetX.value).toBe(-140)

        /** 松手后先平滑滑行到 -(500 + 24) = -524，并立即暴露切页方向，尚未硬切。 */
        vi.advanceTimersByTime(100)
        swipe.onPointerUp(createPointerEvent({ clientX: 160, clientY: 104 }))
        expect(swipe.isDragging.value).toBe(false)
        expect(swipe.isAnimating.value).toBe(true)
        expect(swipe.pendingDirection.value).toBe(1)
        expect(swipe.offsetX.value).toBe(-524)
        expect(onSwipe).not.toHaveBeenCalled()

        /** 过渡结束后静默归零并提交切换，清空待提交方向。 */
        vi.advanceTimersByTime(300)
        expect(swipe.isAnimating.value).toBe(false)
        expect(swipe.pendingDirection.value).toBeNull()
        expect(swipe.offsetX.value).toBe(0)
        expect(onSwipe).toHaveBeenCalledExactlyOnceWith(1)
    })

    it('applies nonlinear edge resistance and smoothly snaps back at the first or last item', () => {
        vi.useFakeTimers()
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            getViewportWidth: () => 500,
            canMovePrev: () => false,
            canMoveNext: () => true,
            transitionDurationMs: 300,
            onSwipe,
        })

        /** 首项继续向右滑时施加非线性阻尼，位移远小于手指移动距离。 */
        swipe.onPointerDown(createPointerEvent({ clientX: 100, clientY: 100 }))
        swipe.onPointerMove(createPointerEvent({ clientX: 250, clientY: 100 }))
        expect(swipe.offsetX.value).toBeGreaterThan(0)
        expect(swipe.offsetX.value).toBeLessThan(60)

        /** 松手后以过渡动画回弹到 0，不触发切换。 */
        swipe.onPointerUp(createPointerEvent({ clientX: 250, clientY: 100 }))
        expect(swipe.isAnimating.value).toBe(true)
        expect(swipe.offsetX.value).toBe(0)
        vi.advanceTimersByTime(300)
        expect(swipe.isAnimating.value).toBe(false)
        expect(onSwipe).not.toHaveBeenCalled()
    })

    it('commits a fast flick based on recent instantaneous velocity even after a slow start', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'))
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            getViewportWidth: () => 800,
            transitionDurationMs: 300,
            onSwipe,
        })

        /** 先慢拖很长时间，最后 30ms 内快速轻扫 40px（速度 ~1.33px/ms）。 */
        swipe.onPointerDown(createPointerEvent({ clientX: 300, clientY: 100 }))
        vi.advanceTimersByTime(400)
        swipe.onPointerMove(createPointerEvent({ clientX: 290, clientY: 100 }))
        vi.advanceTimersByTime(30)
        swipe.onPointerMove(createPointerEvent({ clientX: 250, clientY: 100 }))
        swipe.onPointerUp(createPointerEvent({ clientX: 250, clientY: 100 }))

        expect(swipe.isAnimating.value).toBe(true)
        expect(swipe.offsetX.value).toBe(-824)
        vi.advanceTimersByTime(300)
        expect(onSwipe).toHaveBeenCalledExactlyOnceWith(1)
    })

    it('ignores predominantly vertical gestures', () => {
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({ onSwipe })

        swipe.onPointerDown(createPointerEvent({ clientX: 100, clientY: 100 }))
        swipe.onPointerMove(createPointerEvent({ clientX: 112, clientY: 180 }))
        expect(swipe.isDragging.value).toBe(false)
        expect(swipe.offsetX.value).toBe(0)

        swipe.onPointerUp(createPointerEvent({ clientX: 180, clientY: 190 }))
        expect(onSwipe).not.toHaveBeenCalled()
    })

    it('supports programmatic swipeTo and settles an active animation immediately on rapid consecutive calls', () => {
        vi.useFakeTimers()
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            getViewportWidth: () => 400,
            slideGap: 24,
            transitionDurationMs: 300,
            onSwipe,
        })

        expect(swipe.swipeTo(1)).toBe(true)
        expect(swipe.isAnimating.value).toBe(true)
        expect(swipe.offsetX.value).toBe(-424)
        expect(onSwipe).not.toHaveBeenCalled()

        /** 动画未结束时快速再次点击下一项：先结算上一次切换，再启动第二次动画。 */
        vi.advanceTimersByTime(100)
        expect(swipe.swipeTo(1)).toBe(true)
        expect(onSwipe).toHaveBeenCalledTimes(1)
        expect(onSwipe).toHaveBeenNthCalledWith(1, 1)

        vi.advanceTimersByTime(300)
        expect(onSwipe).toHaveBeenCalledTimes(2)
        expect(onSwipe).toHaveBeenNthCalledWith(2, 1)
    })

    it('handles trackpad horizontal wheel swipes with smooth animation and inertia cooldown', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'))
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            getViewportWidth: () => 500,
            wheelThreshold: 60,
            wheelCooldownMs: 360,
            transitionDurationMs: 300,
            onSwipe,
        })

        const firstWheel = createWheelEvent({ deltaX: 35, deltaY: 2 })
        const secondWheel = createWheelEvent({ deltaX: 35, deltaY: 1 })
        swipe.onWheel(firstWheel)
        expect(firstWheel.preventDefault).toHaveBeenCalledOnce()
        expect(swipe.isAnimating.value).toBe(false)

        swipe.onWheel(secondWheel)
        expect(swipe.isAnimating.value).toBe(true)
        expect(swipe.pendingDirection.value).toBe(1)
        expect(swipe.offsetX.value).toBe(-524)

        /** 冷却期内的惯性滚动不会连跳。 */
        vi.advanceTimersByTime(100)
        swipe.onWheel(createWheelEvent({ deltaX: 90, deltaY: 0 }))
        vi.advanceTimersByTime(200)
        expect(swipe.pendingDirection.value).toBeNull()
        expect(onSwipe).toHaveBeenCalledTimes(1)
        expect(onSwipe).toHaveBeenNthCalledWith(1, 1)

        /** 冷却结束后允许反向滑动切换到上一项。 */
        vi.advanceTimersByTime(100)
        swipe.onWheel(createWheelEvent({ deltaX: -80, deltaY: 0 }))
        expect(swipe.pendingDirection.value).toBe(-1)
        expect(swipe.offsetX.value).toBe(524)
        vi.advanceTimersByTime(300)
        expect(swipe.pendingDirection.value).toBeNull()
        expect(onSwipe).toHaveBeenCalledTimes(2)
        expect(onSwipe).toHaveBeenNthCalledWith(2, -1)
    })

    it('yields pointer and wheel gestures to native video/audio controls and already-prevented events', () => {
        /** 模拟最小 Element 以验证原生交互选择器放行逻辑。 */
        class MockElement {
            readonly selector: string
            readonly scrollWidth = 100
            readonly clientWidth = 100
            readonly scrollLeft = 0
            readonly parentElement: MockElement | null = null

            constructor(selector: string) {
                this.selector = selector
            }

            closest(selectors: string): MockElement | null {
                return selectors.split(',').some(item => item.trim() === this.selector) ? this : null
            }
        }
        vi.stubGlobal('Element', MockElement)

        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({ onSwipe })
        const videoTarget = new MockElement('video') as unknown as EventTarget

        /** 在 <video> 上拖拽进度条或触发横向滚轮时完全放行，不拦截也不切页。 */
        const videoDown = createPointerEvent({ target: videoTarget, clientX: 300, clientY: 100 })
        swipe.onPointerDown(videoDown)
        swipe.onPointerMove(createPointerEvent({ target: videoTarget, clientX: 120, clientY: 100 }))
        swipe.onPointerUp(createPointerEvent({ target: videoTarget, clientX: 120, clientY: 100 }))

        const videoWheel = createWheelEvent({ target: videoTarget, deltaX: 120, deltaY: 0 })
        swipe.onWheel(videoWheel)

        /** 已被子控件 preventDefault 的事件同样放行。 */
        const preventedWheel = createWheelEvent({ defaultPrevented: true, deltaX: 120, deltaY: 0 })
        swipe.onWheel(preventedWheel)

        expect(swipe.isDragging.value).toBe(false)
        expect(swipe.offsetX.value).toBe(0)
        expect(videoWheel.preventDefault).not.toHaveBeenCalled()
        expect(preventedWheel.preventDefault).not.toHaveBeenCalled()
        expect(onSwipe).not.toHaveBeenCalled()
        vi.unstubAllGlobals()
    })

    it('does not treat overflow-visible slide tracks as native horizontal scroll containers', () => {
        vi.useFakeTimers()
        class MockElement {
            readonly scrollWidth: number
            readonly clientWidth: number
            readonly scrollLeft = 0
            readonly overflowX: string
            readonly parentElement: MockElement | null = null

            constructor(overflowX: string, scrollWidth: number, clientWidth: number) {
                this.overflowX = overflowX
                this.scrollWidth = scrollWidth
                this.clientWidth = clientWidth
            }

            closest(): MockElement | null {
                return null
            }
        }
        vi.stubGlobal('Element', MockElement)
        vi.stubGlobal('getComputedStyle', (el: MockElement) => ({ overflowX: el.overflowX }))

        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({ onSwipe, wheelThreshold: 60, transitionDurationMs: 300 })

        /** overflow-x: visible 的三槽位轨道虽有溢出宽度，但不是可滚动容器，正向滚轮应正常切页。 */
        const visibleTrack = new MockElement('visible', 1600, 800) as unknown as EventTarget
        const forwardWheel = createWheelEvent({ target: visibleTrack, deltaX: 120, deltaY: 0 })
        swipe.onWheel(forwardWheel)
        expect(forwardWheel.preventDefault).toHaveBeenCalledOnce()
        vi.advanceTimersByTime(300)
        expect(onSwipe).toHaveBeenCalledExactlyOnceWith(1)

        /** 真正 overflow-x: auto 的横向滚动容器则应放行原生滚动。 */
        vi.advanceTimersByTime(400)
        const scrollableBox = new MockElement('auto', 1600, 800) as unknown as EventTarget
        const nativeScrollWheel = createWheelEvent({ target: scrollableBox, deltaX: 120, deltaY: 0 })
        swipe.onWheel(nativeScrollWheel)
        expect(nativeScrollWheel.preventDefault).not.toHaveBeenCalled()
        expect(onSwipe).toHaveBeenCalledTimes(1)

        vi.unstubAllGlobals()
    })

    it('does not trigger swipes when disabled', () => {
        const onSwipe = vi.fn()
        const swipe = useHorizontalSwipe({
            enabled: () => false,
            onSwipe,
        })

        swipe.onPointerDown(createPointerEvent({ clientX: 200, clientY: 100 }))
        swipe.onPointerMove(createPointerEvent({ clientX: 80, clientY: 100 }))
        swipe.onPointerUp(createPointerEvent({ clientX: 80, clientY: 100 }))
        swipe.onWheel(createWheelEvent({ deltaX: 100, deltaY: 0 }))
        expect(swipe.swipeTo(1)).toBe(false)

        expect(swipe.isDragging.value).toBe(false)
        expect(swipe.isAnimating.value).toBe(false)
        expect(swipe.offsetX.value).toBe(0)
        expect(onSwipe).not.toHaveBeenCalled()
    })
})
