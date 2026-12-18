import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { BridgeConversationItem } from '@askx/module-feishu-bridge/conversation-contract'
import type { BridgeAgentCore } from '../../core/types'
import { useMessageListRendering } from './useMessageListRendering'

/** 捕获组件生命周期，隔离测试原生滚动事件。 */
const hooks = vi.hoisted(() => ({ mounted: [] as (() => void)[], cleanup: [] as (() => void)[] }))
vi.mock('vue', async original => ({
    ...await original<typeof import('vue')>(),
    onMounted: (callback: () => void) => hooks.mounted.push(callback),
    onBeforeUnmount: (callback: () => void) => hooks.cleanup.push(callback),
}))

afterEach(() => {
    hooks.cleanup.forEach(callback => callback())
    hooks.mounted.length = 0
    hooks.cleanup.length = 0
    vi.unstubAllGlobals()
})

describe('消息列表布局', () => {
    it('沿用 80px 锁底阈值、按钮分页锚点与生命周期清理', async () => {
        /** 可手动推进的浏览器动画帧。 */
        let pending: (() => void) | undefined
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { pending = callback; return 1 })
        vi.stubGlobal('cancelAnimationFrame', () => { pending = undefined })
        /** 简化原生滚动视口。 */
        const viewport = { scrollHeight: 1000, scrollTop: 800, clientHeight: 200, addEventListener: vi.fn(), removeEventListener: vi.fn() }
        /** 历史 owner 的分页状态。 */
        const loadingMore = ref(false)
        /** 受控分页请求。 */
        const loadHistory = vi.fn(() => { loadingMore.value = true; return Promise.resolve() })
        /** 测试只提供 helper 实际消费的 Core 接口。 */
        const core = { threadId: ref('one'), historyHub: { messages: ref([]), loading: ref(false), loadingMore, loadHistory } } as unknown as BridgeAgentCore
        /** 布局控制器。 */
        const layout = useMessageListRendering(core)
        layout.scroll.value = { getViewportElement: () => viewport } as unknown as NonNullable<typeof layout.scroll.value>
        hooks.mounted.forEach(callback => callback())
        pending?.()
        expect(viewport.scrollTop).toBe(1000)
        /** 原生滚动监听。 */
        const measure = viewport.addEventListener.mock.calls[0]![1] as () => void
        viewport.scrollTop = 720
        measure()
        expect(layout.pinned.value).toBe(false)
        viewport.scrollTop = 721
        measure()
        expect(layout.pinned.value).toBe(true)
        viewport.scrollTop = 100
        measure()
        expect(loadHistory).not.toHaveBeenCalled()
        layout.more()
        expect(loadHistory).toHaveBeenCalledExactlyOnceWith(true)
        viewport.scrollHeight = 1500
        loadingMore.value = false
        await nextTick()
        await nextTick()
        pending?.()
        expect(viewport.scrollTop).toBe(600)
        layout.latest()
        pending?.()
        expect(viewport.scrollTop).toBe(1500)
        hooks.cleanup.forEach(callback => callback())
        expect(viewport.removeEventListener).toHaveBeenCalledWith('scroll', measure)
    })
    it('卸载后丢弃已排队的 nextTick 和渲染完成通知', async () => {
        /** 帧调度用于确认卸载后没有再次调用。 */
        const schedule = vi.fn(() => 1)
        vi.stubGlobal('requestAnimationFrame', schedule)
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        /** 可触发异步布局的消息快照。 */
        const messages = ref<BridgeConversationItem[]>([])
        /** helper 所需的受控 Core。 */
        const core = { threadId: ref('one'), historyHub: { messages, loading: ref(false), loadingMore: ref(false), loadHistory: vi.fn() } } as unknown as BridgeAgentCore
        /** 布局控制器。 */
        const layout = useMessageListRendering(core)
        messages.value = [{ id: 'new' } as BridgeConversationItem]
        await nextTick()
        hooks.cleanup.forEach(callback => callback())
        schedule.mockClear()
        await nextTick()
        layout.resolveLayout()
        expect(schedule).not.toHaveBeenCalled()
    })

    it('只标记尾部新增消息，历史首载、分页、流式更新和确认 ID 均不重播', async () => {
        vi.stubGlobal('requestAnimationFrame', () => 1)
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        /** 模拟历史和会话 owner 的受控状态。 */
        const messages = ref<BridgeConversationItem[]>([])
        /** 首屏历史加载状态。 */
        const loading = ref(true)
        /** 分页请求状态。 */
        const loadingMore = ref(false)
        /** 当前线程身份。 */
        const threadId = ref('one')
        /** 构造只涉及列表身份的标准测试项。 */
        function item(id: string, clientMessageId?: string) { return { id, clientMessageId, content: '' } as BridgeConversationItem }
        /** 受控 Core 最小消费接口。 */
        const core = { threadId, historyHub: { messages, loading, loadingMore, loadHistory: vi.fn() } } as unknown as BridgeAgentCore
        /** 布局控制器。 */
        const layout = useMessageListRendering(core)
        messages.value = [item('history')]
        loading.value = false
        await nextTick()
        expect([...layout.enteringKeys.value]).toEqual([])
        messages.value = [...messages.value, item('optimistic', 'client')]
        await nextTick()
        expect([...layout.enteringKeys.value]).toEqual(['client'])
        messages.value = [item('history'), item('confirmed', 'client')]
        await nextTick()
        messages.value[1]!.content = 'stream'
        await nextTick()
        expect([...layout.enteringKeys.value]).toEqual(['client'])
        loadingMore.value = true
        await nextTick()
        messages.value = [item('older'), ...messages.value]
        loadingMore.value = false
        await nextTick()
        expect([...layout.enteringKeys.value]).toEqual(['client'])
        threadId.value = 'two'
        messages.value = [item('other-history')]
        await nextTick()
        expect([...layout.enteringKeys.value]).toEqual([])
    })

    it('非锁底且无分页锚点时跳过无效动画帧调度', async () => {
        const schedule = vi.fn(() => 1)
        vi.stubGlobal('requestAnimationFrame', schedule)
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        const viewport = { scrollHeight: 1000, scrollTop: 200, clientHeight: 200, addEventListener: vi.fn(), removeEventListener: vi.fn() }
        const messages = ref<BridgeConversationItem[]>([])
        const core = { threadId: ref('one'), historyHub: { messages, loading: ref(false), loadingMore: ref(false), loadHistory: vi.fn() } } as unknown as BridgeAgentCore
        const layout = useMessageListRendering(core)
        layout.scroll.value = { getViewportElement: () => viewport } as unknown as NonNullable<typeof layout.scroll.value>
        hooks.mounted.forEach(callback => callback())
        const measure = viewport.addEventListener.mock.calls[0]![1] as () => void
        measure()
        expect(layout.pinned.value).toBe(false)
        schedule.mockClear()
        layout.resolveLayout()
        messages.value = [{ id: 'tail', content: 'next' } as BridgeConversationItem]
        await nextTick()
        expect(schedule).not.toHaveBeenCalled()
    })

    it('高度异步增长时保持程序化锁底，向上滚动或主动 unpin 时立即取消锁底', () => {
        let pending: (() => void) | undefined
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { pending = callback; return 1 })
        vi.stubGlobal('cancelAnimationFrame', () => { pending = undefined })
        const viewport = { scrollHeight: 1000, scrollTop: 0, clientHeight: 200, addEventListener: vi.fn(), removeEventListener: vi.fn() }
        const core = { threadId: ref('one'), historyHub: { messages: ref([]), loading: ref(false), loadingMore: ref(false), loadHistory: vi.fn() } } as unknown as BridgeAgentCore
        const layout = useMessageListRendering(core)
        layout.scroll.value = { getViewportElement: () => viewport } as unknown as NonNullable<typeof layout.scroll.value>
        hooks.mounted.forEach(callback => callback())
        // 首次锁底设置 scrollTop=1000（浏览器中相当于最大滚动位置），此时异步撑高使距底部 >= 80px，但不应误取消锁底。
        pending?.()
        expect(viewport.scrollTop).toBe(1000)
        const measure = viewport.addEventListener.mock.calls[0]![1] as () => void
        viewport.scrollHeight = 1400
        measure()
        expect(layout.pinned.value).toBe(true)

        // 当用户实际向上滚动（scrollTop < lastScrollTop）时，应立即退出锁底。
        viewport.scrollTop = 900
        measure()
        expect(layout.pinned.value).toBe(false)

        // 恢复锁底后调用 unpin() 应立即取消锁底与待执行帧。
        layout.latest()
        expect(layout.pinned.value).toBe(true)
        layout.unpin()
        expect(layout.pinned.value).toBe(false)
        expect(pending).toBeUndefined()
    })

    it('向上滚动到顶部窗口时自动触发更早分页并保持阅读位置', async () => {
        let pending: (() => void) | undefined
        vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { pending = callback; return 1 })
        vi.stubGlobal('cancelAnimationFrame', () => { pending = undefined })
        const viewport = { scrollHeight: 1200, scrollTop: 300, clientHeight: 200, addEventListener: vi.fn(), removeEventListener: vi.fn() }
        const messages = ref([{ id: 'm1', content: 'hi' } as BridgeConversationItem])
        const loading = ref(false)
        const loadingMore = ref(false)
        const nextCursor = ref<string | null>('cursor-1')
        const loadHistory = vi.fn(() => { loadingMore.value = true; return Promise.resolve() })
        const core = { threadId: ref('one'), historyHub: { messages, loading, loadingMore, nextCursor, loadHistory } } as unknown as BridgeAgentCore
        const layout = useMessageListRendering(core)
        layout.scroll.value = { getViewportElement: () => viewport } as unknown as NonNullable<typeof layout.scroll.value>
        hooks.mounted.forEach(callback => callback())
        const measure = viewport.addEventListener.mock.calls[0]![1] as () => void

        // 仍在阈值外（100px > 48px）不触发，回到顶部窗口（<= 48px）自动触发一次分页。
        viewport.scrollTop = 100
        measure()
        expect(loadHistory).not.toHaveBeenCalled()

        viewport.scrollTop = 32
        measure()
        expect(loadHistory).toHaveBeenCalledExactlyOnceWith(true)

        // 加载完成后通过分页锚点还原视口阅读位置。
        viewport.scrollHeight = 1700
        nextCursor.value = 'cursor-2'
        loadingMore.value = false
        await nextTick()
        await nextTick()
        pending?.()
        expect(viewport.scrollTop).toBe(532)
    })

    it('同一游标未推进、正在加载、无游标、向下滚动或锚点跳转期间不重复触顶拉取', () => {
        vi.stubGlobal('requestAnimationFrame', () => 1)
        vi.stubGlobal('cancelAnimationFrame', vi.fn())
        const viewport = { scrollHeight: 1200, scrollTop: 200, clientHeight: 200, addEventListener: vi.fn(), removeEventListener: vi.fn() }
        const messages = ref([{ id: 'm1', content: 'hi' } as BridgeConversationItem])
        const loading = ref(false)
        const loadingMore = ref(false)
        const nextCursor = ref<string | null>('cursor-1')
        const loadHistory = vi.fn()
        const core = { threadId: ref('one'), historyHub: { messages, loading, loadingMore, nextCursor, loadHistory } } as unknown as BridgeAgentCore
        const layout = useMessageListRendering(core)
        layout.scroll.value = { getViewportElement: () => viewport } as unknown as NonNullable<typeof layout.scroll.value>
        hooks.mounted.forEach(callback => callback())
        const measure = viewport.addEventListener.mock.calls[0]![1] as () => void
        const wheel = viewport.addEventListener.mock.calls[1]![1] as (event: { deltaY: number }) => void

        // 锚点跳转后即使落在顶部（0..48px），未收到用户滚轮/触屏前也抑制自动拉取。
        layout.unpin()
        viewport.scrollTop = 12
        measure()
        expect(loadHistory).not.toHaveBeenCalled()

        // 用户主动向上滚轮后再向上触顶才触发。
        wheel({ deltaY: -40 })
        viewport.scrollTop = 200
        measure()
        viewport.scrollTop = 20
        measure()
        expect(loadHistory).toHaveBeenCalledTimes(1)

        // 同一游标（未离开 >96px 重臂区）再次上滑到顶部时不重复请求。
        viewport.scrollTop = 10
        measure()
        expect(loadHistory).toHaveBeenCalledTimes(1)

        // 向下滚动到 40px 同样不触发；无游标或正在加载也不触发。
        viewport.scrollTop = 40
        measure()
        expect(loadHistory).toHaveBeenCalledTimes(1)

        // 离开顶部 > 96px 并重新 arm 后，若游标仍存在且为空闲可重拉；无游标/loading 则忽略。
        viewport.scrollTop = 120
        measure()
        loading.value = true
        viewport.scrollTop = 10
        measure()
        expect(loadHistory).toHaveBeenCalledTimes(1)

        loading.value = false
        viewport.scrollTop = 120
        measure()
        nextCursor.value = null
        viewport.scrollTop = 10
        measure()
        expect(loadHistory).toHaveBeenCalledTimes(1)
    })
})
