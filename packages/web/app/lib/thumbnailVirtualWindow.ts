/** 计算水平虚拟窗口所需的基础几何与滚动状态参数。 */
export interface HorizontalVirtualWindowInput {
    /** 列表总条目数。 */
    readonly totalCount: number
    /** 单个缩略图条目的固定布局宽度（像素）。 */
    readonly itemSizePx: number
    /** 相邻缩略图条目之间的固定间距（像素）。 */
    readonly gapPx: number
    /** 轨道首尾用于首项/末项居中的对称留白宽度（像素）。 */
    readonly sidePaddingPx: number
    /** 当前可滚动视口的水平滚动偏移量（像素）。 */
    readonly scrollLeft: number
    /** 当前可滚动视口的可见宽度（像素）。 */
    readonly viewportWidth: number
    /** 在可见窗口首尾之外额外预渲染的缓冲条目数。 */
    readonly overscan: number
}

/** 水平虚拟窗口计算结果。 */
export interface HorizontalVirtualWindow {
    /** 当前需要渲染的起始下标（含）；列表为空时为 0。 */
    readonly startIndex: number
    /** 当前需要渲染的结束下标（含）；列表为空时为 -1。 */
    readonly endIndex: number
    /** 单个缩略图条目的水平步长（`itemSizePx + gapPx`）。 */
    readonly stepPx: number
    /** 包含首尾居中留白的虚拟轨道总宽度（像素）。 */
    readonly totalWidthPx: number
}

/**
 * 将数值归一化为有限且不小于下限的安全数值。
 * @param value 原始数值。
 * @param min 允许的最小值，非有限值时回退为该值。
 * @returns 归一化后的安全数值。
 */
function toSafeNumber(value: number, min: number): number {
    if (!Number.isFinite(value)) return min
    return Math.max(min, value)
}

/**
 * 计算底部缩略图轨道首尾用于居中首末项的对称留白宽度（对应 `calc(50% - itemSize / 2)`）。
 * @param viewportWidth 滚动视口宽度（像素）。
 * @param itemSizePx 单个缩略图固定宽度（像素）。
 * @returns 首尾留白宽度（像素）。
 */
export function getThumbnailSidePaddingPx(viewportWidth: number, itemSizePx: number): number {
    const safeViewport = toSafeNumber(viewportWidth, 0)
    const safeItemSize = toSafeNumber(itemSizePx, 0)
    return Math.max(0, safeViewport / 2 - safeItemSize / 2)
}

/**
 * 计算指定下标缩略图在虚拟轨道内的水平左偏移量（像素）。
 * @param index 条目下标。
 * @param stepPx 单个条目含间距的步长（像素）。
 * @param sidePaddingPx 轨道左侧留白宽度（像素）。
 * @returns 相对轨道左边界的 `translateX` 像素值。
 */
export function getThumbnailItemOffsetPx(index: number, stepPx: number, sidePaddingPx: number): number {
    const safeIndex = toSafeNumber(index, 0)
    const safeStep = toSafeNumber(stepPx, 1)
    const safeSidePadding = toSafeNumber(sidePaddingPx, 0)
    return safeSidePadding + safeIndex * safeStep
}

/**
 * 计算将指定缩略图水平居中所需设置的容器 `scrollLeft` 目标值（像素）。
 * @param index 目标缩略图下标。
 * @param itemSizePx 单个缩略图宽度（像素）。
 * @param gapPx 相邻缩略图间距（像素）。
 * @param sidePaddingPx 轨道左侧留白宽度（像素）。
 * @param viewportWidth 滚动视口宽度（像素）。
 * @returns 钳位到非负区间的目标 `scrollLeft`。
 */
export function getThumbnailCenterScrollLeft(
    index: number,
    itemSizePx: number,
    gapPx: number,
    sidePaddingPx: number,
    viewportWidth: number,
): number {
    const safeIndex = toSafeNumber(index, 0)
    const safeItemSize = toSafeNumber(itemSizePx, 1)
    const safeGap = toSafeNumber(gapPx, 0)
    const safeSidePadding = toSafeNumber(sidePaddingPx, 0)
    const safeViewportWidth = toSafeNumber(viewportWidth, 0)
    const stepPx = safeItemSize + safeGap
    return Math.max(0, safeSidePadding + safeIndex * stepPx + safeItemSize / 2 - safeViewportWidth / 2)
}

/**
 * 根据视口尺寸、滚动偏移与缓冲区大小计算水平虚拟列表的可见下标窗口与轨道总宽度。
 * 对越界或动态缩容后的旧滚动偏移做安全钳位，避免窗口漂移到列表外而只渲染孤立节点。
 * @param input 水平虚拟窗口计算输入参数。
 * @returns 包含起止下标、条目步长与轨道总宽度的窗口结果。
 */
export function calculateHorizontalVirtualWindow(input: HorizontalVirtualWindowInput): HorizontalVirtualWindow {
    const count = Math.floor(toSafeNumber(input.totalCount, 0))
    const itemSize = toSafeNumber(input.itemSizePx, 1)
    const gap = toSafeNumber(input.gapPx, 0)
    const stepPx = itemSize + gap
    const sidePadding = toSafeNumber(input.sidePaddingPx, 0)
    const safeViewportWidth = toSafeNumber(input.viewportWidth, 0)
    const safeOverscan = Math.floor(toSafeNumber(input.overscan, 0))

    if (count === 0) {
        return {
            startIndex: 0,
            endIndex: -1,
            stepPx,
            totalWidthPx: sidePadding * 2,
        }
    }

    const contentWidth = count * itemSize + (count - 1) * gap
    const totalWidthPx = sidePadding * 2 + contentWidth
    const maxScrollLeft = Math.max(0, totalWidthPx - safeViewportWidth)
    const clampedScrollLeft = Math.min(maxScrollLeft, toSafeNumber(input.scrollLeft, 0))

    const rawStart = Math.floor((clampedScrollLeft - sidePadding) / stepPx)
    const rawEnd = Math.floor((clampedScrollLeft + safeViewportWidth - sidePadding) / stepPx)
    const startIndex = Math.max(0, Math.min(count - 1, rawStart - safeOverscan))
    const endIndex = Math.max(startIndex, Math.min(count - 1, rawEnd + safeOverscan))

    return {
        startIndex,
        endIndex,
        stepPx,
        totalWidthPx,
    }
}
