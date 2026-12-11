import { effectScope, ref, type VNode } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FilePreviewItem } from '@/components/common/file-preview/index.vue'
import { mountComponent } from '@/utils/componentMount'
import { resetFilePreviewOverlayForTests, useFilePreviewOverlay } from './useFilePreviewOverlay'

vi.mock('@/utils/componentMount', () => ({ mountComponent: vi.fn() }))

/** 创建最小预览条目用于测试动态宿主生命周期。 */
function createSampleItems(): FilePreviewItem[] {
    return [
        { id: '1', name: 'sample.png', kind: 'image', url: 'blob:sample' },
        { id: '2', name: 'README.md', kind: 'file', size: 128 },
    ]
}

beforeEach(() => {
    resetFilePreviewOverlayForTests()
    vi.stubGlobal('useNuxtApp', () => ({
        runWithContext: <T>(fn: () => T) => fn(),
    }))
})

afterEach(() => {
    resetFilePreviewOverlayForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
})

describe('useFilePreviewOverlay', () => {
    it('mounts dynamically via componentMount, reuses the host on repeated open, and unmounts after close', () => {
        vi.useFakeTimers()
        const unmount = vi.fn()
        vi.mocked(mountComponent).mockReturnValue({
            instance: null,
            container: {} as HTMLElement,
            unmount,
        })

        const overlay = useFilePreviewOverlay()
        const firstHandle = overlay.open({ items: createSampleItems(), startIndex: 0 })
        expect(firstHandle.isOpen()).toBe(true)
        expect(mountComponent).toHaveBeenCalledTimes(1)

        /** 重复打开时复用同一个动态宿主，不重复创建 DOM 容器。 */
        const secondHandle = overlay.open({ items: createSampleItems(), startIndex: 1 })
        expect(firstHandle.isOpen()).toBe(false)
        expect(secondHandle.isOpen()).toBe(true)
        expect(mountComponent).toHaveBeenCalledTimes(1)

        /** 关闭弹层后等待过渡完成自动卸载宿主。 */
        secondHandle.close()
        expect(secondHandle.isOpen()).toBe(false)
        expect(unmount).not.toHaveBeenCalled()
        vi.advanceTimersByTime(250)
        expect(unmount).toHaveBeenCalledOnce()
    })

    it('releases and unmounts immediately when the caller scope is disposed', () => {
        const unmount = vi.fn()
        const onAnimatingChange = vi.fn()
        vi.mocked(mountComponent).mockReturnValue({
            instance: null,
            container: {} as HTMLElement,
            unmount,
        })

        const scope = effectScope()
        const handle = scope.run(() => {
            const overlay = useFilePreviewOverlay()
            return overlay.open({
                items: createSampleItems(),
                onAnimatingChange,
            })
        })!

        expect(handle.isOpen()).toBe(true)
        scope.stop()
        expect(handle.isOpen()).toBe(false)
        expect(onAnimatingChange).toHaveBeenCalledWith(false)
        expect(unmount).toHaveBeenCalledOnce()
    })

    it('forwards static and reactive virtualThumbnail and thumbnailOverscan props to FilePreview', () => {
        const unmount = vi.fn()
        vi.mocked(mountComponent).mockReturnValue({
            instance: null,
            container: {} as HTMLElement,
            unmount,
        })

        const virtualThumbnail = ref(false)
        const thumbnailOverscan = ref<number | undefined>(8)
        const overlay = useFilePreviewOverlay()
        overlay.open({
            items: createSampleItems(),
            virtualThumbnail,
            thumbnailOverscan,
        })

        /** 断言传入 mountComponent 的宿主定义并在测试中提取其渲染函数返回值。 */
        const hostDef = vi.mocked(mountComponent).mock.calls[0]?.[0] as {
            setup?: () => () => VNode | null
        } | undefined
        const renderHost = hostDef?.setup?.()
        expect(typeof renderHost).toBe('function')

        const firstVnode = renderHost?.()
        expect(firstVnode?.props?.virtualThumbnail).toBe(false)
        expect(firstVnode?.props?.thumbnailOverscan).toBe(8)

        virtualThumbnail.value = true
        thumbnailOverscan.value = 10
        const updatedVnode = renderHost?.()
        expect(updatedVnode?.props?.virtualThumbnail).toBe(true)
        expect(updatedVnode?.props?.thumbnailOverscan).toBe(10)
    })
})
