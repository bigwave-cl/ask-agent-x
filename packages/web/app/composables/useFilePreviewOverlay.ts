import {
    defineAsyncComponent,
    defineComponent,
    getCurrentScope,
    h,
    onScopeDispose,
    ref,
    shallowRef,
    toValue,
    type MaybeRefOrGetter,
} from 'vue'
import type { FilePreviewItem, FilePreviewLabels } from '@/components/common/file-preview/index.vue'
import { mountComponent, type MountComponentReturn } from '@/utils/componentMount'

/** 打开动态文件预览弹层时的参数。 */
export interface OpenFilePreviewOverlayOptions {
    /** 预览组条目列表，支持传入响应式 ref 或 getter 以同步异步生成的视频封面。 */
    readonly items: MaybeRefOrGetter<readonly FilePreviewItem[]>
    /** 初始打开的条目下标，默认 0。 */
    readonly startIndex?: number
    /** 可选的本地化文案覆盖，支持响应式以响应语言切换。 */
    readonly labels?: MaybeRefOrGetter<Partial<FilePreviewLabels> | undefined>
    /** 触发打开的按钮元素，弹层关闭后归还键盘焦点。 */
    readonly trigger?: HTMLElement
    /** 是否开启底部缩略图导航虚拟列表，大数量文件组建议开启，支持响应式传入。 */
    readonly virtualThumbnail?: MaybeRefOrGetter<boolean | undefined>
    /** 开启底部虚拟列表时视口两侧额外预渲染的缓冲项数量，支持响应式传入。 */
    readonly thumbnailOverscan?: MaybeRefOrGetter<number | undefined>
    /** 滑动或切页动画进行状态回调，供调用方暂停/恢复后台重任务。 */
    readonly onAnimatingChange?: (animating: boolean) => void
    /** 下载失败回调。 */
    readonly onDownloadError?: (item: FilePreviewItem) => void
}

/** 单次打开的文件预览会话句柄。 */
export interface FilePreviewOverlayHandle {
    /** 关闭本次打开的预览弹层。 */
    close: () => void
    /** 当前会话是否仍处于打开状态。 */
    isOpen: () => boolean
}

/** 动态宿主内部维护的活动会话记录。 */
interface PreviewOverlaySession {
    /** 发起本次打开的调用方作用域标识。 */
    readonly caller: symbol
    /** 每次打开递增的唯一会话标识。 */
    readonly token: symbol
    /** 打开参数。 */
    readonly options: OpenFilePreviewOverlayOptions
}

/** 弹层关闭过渡完成后延迟卸载动态 DOM 容器的时间（毫秒）。 */
const unmountAfterCloseDelayMs = 220

/** 全局单例动态预览宿主状态（仅客户端按需挂载一次，关闭完成后自动卸载）。 */
let sharedPresenter: {
    open: (options: OpenFilePreviewOverlayOptions, caller: symbol) => FilePreviewOverlayHandle
    releaseCaller: (caller: symbol) => void
} | null = null

/** 创建按需动态挂载的全屏预览弹层控制器。 */
function getOrCreatePreviewPresenter(nuxtApp: ReturnType<typeof useNuxtApp>) {
    if (sharedPresenter) return sharedPresenter

    const session = shallowRef<PreviewOverlaySession | null>(null)
    const isOpen = ref(false)
    const activeIndex = ref(0)
    let mounted: MountComponentReturn | null = null
    let unmountTimer: ReturnType<typeof setTimeout> | undefined

    /** 取消待执行的延迟卸载计时器。 */
    function cancelScheduledUnmount(): void {
        if (unmountTimer !== undefined) {
            clearTimeout(unmountTimer)
            unmountTimer = undefined
        }
    }

    /** 彻底卸载动态宿主 DOM 容器。 */
    function destroyMountedHost(): void {
        cancelScheduledUnmount()
        const target = mounted
        mounted = null
        session.value = null
        isOpen.value = false
        target?.unmount()
    }

    /** 调度关闭动画完成后的 DOM 卸载。 */
    function scheduleUnmount(expectedToken: symbol): void {
        cancelScheduledUnmount()
        unmountTimer = setTimeout(() => {
            unmountTimer = undefined
            if (!isOpen.value && session.value?.token === expectedToken) {
                destroyMountedHost()
            }
        }, unmountAfterCloseDelayMs)
    }

    /** 确保动态宿主组件已挂载到客户端应用上下文中。 */
    function ensureMounted(): boolean {
        if (mounted?.container) return true
        const AsyncFilePreview = defineAsyncComponent(() => import('@/components/common/file-preview/index.vue'))

        const Host = defineComponent({
            name: 'FilePreviewOverlayHost',
            setup() {
                return () => {
                    const current = session.value
                    if (!current) return null
                    const items = toValue(current.options.items)
                    const labels = toValue(current.options.labels)
                    const virtualThumbnail = toValue(current.options.virtualThumbnail) ?? false
                    const thumbnailOverscan = toValue(current.options.thumbnailOverscan)
                    const clampedIndex = items.length > 0
                        ? Math.min(items.length - 1, Math.max(0, activeIndex.value))
                        : 0

                    return h(AsyncFilePreview, {
                        open: isOpen.value && items.length > 0,
                        items,
                        index: clampedIndex,
                        labels,
                        virtualThumbnail,
                        thumbnailOverscan,
                        'onUpdate:open': (nextOpen: boolean) => {
                            if (session.value !== current) return
                            isOpen.value = nextOpen
                            if (!nextOpen) {
                                current.options.onAnimatingChange?.(false)
                                scheduleUnmount(current.token)
                            }
                        },
                        'onUpdate:index': (nextIndex: number) => {
                            if (session.value === current) activeIndex.value = nextIndex
                        },
                        onAnimatingChange: (animating: boolean) => {
                            if (session.value === current) current.options.onAnimatingChange?.(animating)
                        },
                        onDownloadError: (item: FilePreviewItem) => {
                            if (session.value === current) current.options.onDownloadError?.(item)
                        },
                        onCloseAutoFocus: (event: Event) => {
                            event.preventDefault()
                            if (session.value === current && !isOpen.value) {
                                current.options.trigger?.focus()
                            }
                        },
                    })
                }
            },
        })

        const nextMounted = nuxtApp.runWithContext(() => mountComponent(Host)) as MountComponentReturn
        if (!nextMounted.container) return false
        mounted = nextMounted
        return true
    }

    sharedPresenter = {
        open(options, caller) {
            if (import.meta.server) {
                return { close: () => {}, isOpen: () => false }
            }
            const initialItems = toValue(options.items)
            if (!initialItems.length) {
                return { close: () => {}, isOpen: () => false }
            }

            cancelScheduledUnmount()
            if (session.value && session.value.caller !== caller) {
                session.value.options.onAnimatingChange?.(false)
            }

            if (!ensureMounted()) {
                return { close: () => {}, isOpen: () => false }
            }

            const token = Symbol('file-preview-session')
            const nextSession: PreviewOverlaySession = { caller, token, options }
            session.value = nextSession
            activeIndex.value = Math.min(initialItems.length - 1, Math.max(0, options.startIndex ?? 0))
            isOpen.value = true

            return {
                close() {
                    if (session.value?.token !== token || !isOpen.value) return
                    isOpen.value = false
                    options.onAnimatingChange?.(false)
                    scheduleUnmount(token)
                },
                isOpen() {
                    return session.value?.token === token && isOpen.value
                },
            }
        },
        releaseCaller(caller) {
            if (session.value?.caller !== caller) return
            session.value.options.onAnimatingChange?.(false)
            destroyMountedHost()
        },
    }

    return sharedPresenter
}

/** 仅用于单元测试在用例之间重置模块级动态宿主。 */
export function resetFilePreviewOverlayForTests(): void {
    sharedPresenter = null
}

/**
 * 提供基于 `componentMount` 动态按需挂载的全屏文件预览弹层入口。
 * 自动绑定当前 Nuxt 应用上下文，处理重复打开复用、关闭完成卸载与调用方作用域销毁清理。
 */
export function useFilePreviewOverlay(): {
    /** 动态挂载并打开全屏文件预览弹层。 */
    open: (options: OpenFilePreviewOverlayOptions) => FilePreviewOverlayHandle
    /** 关闭当前调用方作用域打开的预览弹层。 */
    close: () => void
} {
    if (import.meta.server) {
        return {
            open: () => ({ close: () => {}, isOpen: () => false }),
            close: () => {},
        }
    }

    const nuxtApp = useNuxtApp()
    const presenter = getOrCreatePreviewPresenter(nuxtApp)
    const caller = Symbol('file-preview-caller')
    let activeHandle: FilePreviewOverlayHandle | null = null

    if (getCurrentScope()) {
        onScopeDispose(() => {
            activeHandle = null
            presenter.releaseCaller(caller)
        })
    }

    return {
        open(options) {
            activeHandle = presenter.open(options, caller)
            return activeHandle
        },
        close() {
            activeHandle?.close()
            activeHandle = null
        },
    }
}
