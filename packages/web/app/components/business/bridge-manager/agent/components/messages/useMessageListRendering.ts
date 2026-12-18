import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import type { BridgeAgentCore } from '../../core/types'

/** 滚动接近顶部多少像素以内自动触发更早历史拉取。 */
const TOP_AUTO_LOAD_THRESHOLD = 48
/** 离开顶部多少像素后允许对同一游标重新触发自动拉取。 */
const TOP_AUTO_LOAD_REARM_OFFSET = 96

/** 管理列表锁底、按钮及触顶分页锚点与异步正文布局，沿用 80px 阈值。 */
export function useMessageListRendering({ threadId, historyHub }: BridgeAgentCore) {
    /** 项目滚动组件公开接口。 */
    const scroll = ref<InstanceType<typeof ScrollArea> | null>(null)
    /** 列表内容包裹元素，用于监听正文高度异步变化并维持锁底。 */
    const contentRef = ref<HTMLElement | null>(null)
    /** 当前监听的滚动视口（同步公开给左侧消息锚点栏复用）。 */
    const viewportElement = ref<HTMLElement | null>(null)
    /** 用户是否正在阅读历史。 */
    const pinned = ref(true)
    /** 顶部分页的视觉锚点。 */
    let anchor: { height: number, top: number } | undefined
    /** 当前监听的视口。 */
    let viewport: HTMLElement | null = null
    /** 卸载后拒绝已排队的微任务继续调度动画帧。 */
    let disposed = false
    /** 仅记录当前会话尾部新增消息，避免历史和流式更新重播入场。 */
    const enteringKeys = ref<ReadonlySet<string>>(new Set())
    /** 本帧布局任务。 */
    let frame = 0
    /** 上一次记录的滚动位置，用于区分用户向上滚动与列表高度异步撑开。 */
    let lastScrollTop = 0
    /** 正在执行程序化锁底期间，避免异步高度增长触发的滚动事件误取消锁底。 */
    let autoPinning = false
    /** 最近一次已自动拉取的分页游标，避免同一游标在失败或未推进时重复请求。 */
    let lastAutoLoadCursor: string | null = null
    /** 锚点点击跳转期间抑制触顶自动拉取，直到用户主动滚动或离开顶部窗口。 */
    let suppressTopAutoLoad = false
    /** 内容高度监听器。 */
    let contentResizeObserver: ResizeObserver | undefined

    /** 根据距底部和顶部距离更新锁底状态并在触顶上滑时自动加载更早历史。 */
    function measure() {
        if (!viewport) return
        const currentTop = viewport.scrollTop
        const scrollingUp = currentTop < lastScrollTop
        const distanceFromBottom = viewport.scrollHeight - currentTop - viewport.clientHeight
        if (currentTop > TOP_AUTO_LOAD_REARM_OFFSET) {
            lastAutoLoadCursor = null
            suppressTopAutoLoad = false
        }
        if (distanceFromBottom < 80) {
            autoPinning = false
            if (!pinned.value) pinned.value = true
        }
        else if (!autoPinning || scrollingUp) {
            autoPinning = false
            if (pinned.value) pinned.value = false
        }
        lastScrollTop = currentTop
        const cursor = historyHub.nextCursor?.value ?? null
        if (
            scrollingUp
            && currentTop <= TOP_AUTO_LOAD_THRESHOLD
            && !autoPinning
            && !anchor
            && !suppressTopAutoLoad
            && viewport.scrollHeight > viewport.clientHeight
            && cursor
            && cursor !== lastAutoLoadCursor
            && !historyHub.loading.value
            && !historyHub.loadingMore.value
            && historyHub.messages.value.length > 0
        ) {
            lastAutoLoadCursor = cursor
            more()
        }
    }

    /** 用户主动向上滚轮或触屏操作时立即退出自动锁底与跳转抑制窗口。 */
    function onUserWheel(event: WheelEvent) {
        if (event.deltaY < 0) {
            autoPinning = false
            suppressTopAutoLoad = false
        }
    }
    function onUserTouchStart() {
        autoPinning = false
        suppressTopAutoLoad = false
    }

    /** 渲染和折叠完成后，仅在锁底或分页锚点生效时调度单帧布局校准。 */
    function resolveLayout() {
        if (disposed || (!anchor && !pinned.value)) return
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
            if (disposed || !viewport) return
            if (anchor && !historyHub.loadingMore.value) {
                viewport.scrollTop = anchor.top + viewport.scrollHeight - anchor.height
                lastScrollTop = viewport.scrollTop
                anchor = undefined
            }
            else if (!anchor && pinned.value) {
                autoPinning = true
                viewport.scrollTop = viewport.scrollHeight
                lastScrollTop = viewport.scrollTop
            }
        })
    }

    /** 保持分页前的第一条可见消息位置。 */
    function more() {
        if (viewport) anchor = { height: viewport.scrollHeight, top: viewport.scrollTop }
        void historyHub.loadHistory(true)
    }

    /** 用户主动回到最新消息后恢复跟随。 */
    function latest() { pinned.value = true; autoPinning = true; resolveLayout() }

    /** 点击消息锚点等主动跳转前先退出自动锁底、抑制触顶误加载并取消未执行的帧校准。 */
    function unpin() {
        autoPinning = false
        pinned.value = false
        suppressTopAutoLoad = true
        anchor = undefined
        cancelAnimationFrame(frame)
    }

    watch(
        () => ({ thread: threadId.value, keys: historyHub.messages.value.map(item => item.clientMessageId || item.id), loading: historyHub.loading.value, loadingMore: historyHub.loadingMore.value }),
        (current, previous) => {
            if (current.thread !== previous.thread || current.loading) enteringKeys.value = new Set()
            else if (!current.loading && !previous.loading && !current.loadingMore && !previous.loadingMore
              && current.keys.length > previous.keys.length
              && previous.keys.every((key, index) => current.keys[index] === key)) {
                enteringKeys.value = new Set([...enteringKeys.value, ...current.keys.slice(previous.keys.length)])
            }
        },
    )
    watch(threadId, () => {
        pinned.value = true
        autoPinning = false
        suppressTopAutoLoad = false
        lastAutoLoadCursor = null
        anchor = undefined
        resolveLayout()
    })
    watch(() => historyHub.nextCursor?.value, (next, previous) => {
        if (next !== previous) lastAutoLoadCursor = null
    })
    watch([historyHub.messages, () => historyHub.messages.value.at(-1)?.content?.length], () => {
        if (anchor || pinned.value) void nextTick(resolveLayout)
    })
    watch(() => historyHub.loading.value, (loadingNow, wasLoading) => {
        if (!loadingNow && wasLoading && !anchor && pinned.value) {
            void nextTick(resolveLayout)
        }
    })
    watch(() => historyHub.loadingMore.value, value => { if (!value) void nextTick(resolveLayout) })

    watch(contentRef, (element, previousElement) => {
        if (previousElement) contentResizeObserver?.unobserve(previousElement)
        if (element) contentResizeObserver?.observe(element)
    })

    onMounted(() => {
        viewport = scroll.value?.getViewportElement() ?? null
        viewportElement.value = viewport
        lastScrollTop = viewport?.scrollTop ?? 0
        viewport?.addEventListener('scroll', measure, { passive: true })
        viewport?.addEventListener('wheel', onUserWheel, { passive: true })
        viewport?.addEventListener('touchstart', onUserTouchStart, { passive: true })
        if (typeof ResizeObserver !== 'undefined') {
            contentResizeObserver = new ResizeObserver(() => {
                if (pinned.value && !anchor && !historyHub.loadingMore.value) resolveLayout()
            })
            if (contentRef.value) contentResizeObserver.observe(contentRef.value)
        }
        resolveLayout()
    })
    onBeforeUnmount(() => {
        disposed = true
        contentResizeObserver?.disconnect()
        contentResizeObserver = undefined
        viewport?.removeEventListener('scroll', measure)
        viewport?.removeEventListener('wheel', onUserWheel)
        viewport?.removeEventListener('touchstart', onUserTouchStart)
        viewport = null
        viewportElement.value = null
        anchor = undefined
        cancelAnimationFrame(frame)
    })
    return { scroll, contentRef, viewportElement, pinned, resolveLayout, more, latest, unpin, enteringKeys }
}
