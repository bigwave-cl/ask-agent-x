import { describe, expect, it } from 'vitest'
import {
    calculateHorizontalVirtualWindow,
    getThumbnailCenterScrollLeft,
    getThumbnailItemOffsetPx,
    getThumbnailSidePaddingPx,
} from './thumbnailVirtualWindow'

describe('thumbnailVirtualWindow', () => {
    it('returns an empty range for empty item collections', () => {
        const viewportWidth = 1000
        const sidePaddingPx = getThumbnailSidePaddingPx(viewportWidth, 56)
        expect(sidePaddingPx).toBe(472)

        const result = calculateHorizontalVirtualWindow({
            totalCount: 0,
            itemSizePx: 56,
            gapPx: 12,
            sidePaddingPx,
            scrollLeft: 300,
            viewportWidth,
            overscan: 6,
        })

        expect(result).toEqual({
            startIndex: 0,
            endIndex: -1,
            stepPx: 68,
            totalWidthPx: 944,
        })
    })

    it('renders all items when small collections fit inside viewport', () => {
        const viewportWidth = 1000
        const sidePaddingPx = getThumbnailSidePaddingPx(viewportWidth, 56)

        const result = calculateHorizontalVirtualWindow({
            totalCount: 5,
            itemSizePx: 56,
            gapPx: 12,
            sidePaddingPx,
            scrollLeft: 0,
            viewportWidth,
            overscan: 6,
        })

        expect(result).toEqual({
            startIndex: 0,
            endIndex: 4,
            stepPx: 68,
            totalWidthPx: 472 * 2 + 5 * 56 + 4 * 12,
        })
    })

    it('renders only bounded visible windows at start, middle, and end for 200 and 2000 items', () => {
        const viewportWidth = 1000
        const itemSizePx = 56
        const gapPx = 12
        const sidePaddingPx = getThumbnailSidePaddingPx(viewportWidth, itemSizePx)

        for (const totalCount of [200, 2000]) {
            const firstCenter = getThumbnailCenterScrollLeft(0, itemSizePx, gapPx, sidePaddingPx, viewportWidth)
            expect(firstCenter).toBe(0)

            const atStart = calculateHorizontalVirtualWindow({
                totalCount,
                itemSizePx,
                gapPx,
                sidePaddingPx,
                scrollLeft: firstCenter,
                viewportWidth,
                overscan: 6,
            })
            expect(atStart.startIndex).toBe(0)
            expect(atStart.endIndex).toBe(13)
            expect(atStart.totalWidthPx).toBe(sidePaddingPx * 2 + totalCount * itemSizePx + (totalCount - 1) * gapPx)

            const midIndex = Math.floor(totalCount / 2)
            const midCenter = getThumbnailCenterScrollLeft(midIndex, itemSizePx, gapPx, sidePaddingPx, viewportWidth)
            const atMiddle = calculateHorizontalVirtualWindow({
                totalCount,
                itemSizePx,
                gapPx,
                sidePaddingPx,
                scrollLeft: midCenter,
                viewportWidth,
                overscan: 6,
            })
            expect(atMiddle.startIndex).toBeGreaterThan(midIndex - 20)
            expect(atMiddle.startIndex).toBeLessThan(midIndex)
            expect(atMiddle.endIndex).toBeGreaterThan(midIndex)
            expect(atMiddle.endIndex).toBeLessThan(midIndex + 20)
            expect(atMiddle.endIndex - atMiddle.startIndex + 1).toBeLessThanOrEqual(28)

            const lastIndex = totalCount - 1
            const lastCenter = getThumbnailCenterScrollLeft(lastIndex, itemSizePx, gapPx, sidePaddingPx, viewportWidth)
            const maxScrollLeft = atStart.totalWidthPx - viewportWidth
            expect(lastCenter).toBe(maxScrollLeft)

            const atEnd = calculateHorizontalVirtualWindow({
                totalCount,
                itemSizePx,
                gapPx,
                sidePaddingPx,
                scrollLeft: lastCenter,
                viewportWidth,
                overscan: 6,
            })
            expect(atEnd.endIndex).toBe(lastIndex)
            expect(atEnd.startIndex).toBe(lastIndex - 7 - 6)
        }
    })

    it('clamps stale scrollLeft when list shrinks dynamically and preserves trailing window', () => {
        const viewportWidth = 800
        const sidePaddingPx = getThumbnailSidePaddingPx(viewportWidth, 56)

        const result = calculateHorizontalVirtualWindow({
            totalCount: 20,
            itemSizePx: 56,
            gapPx: 12,
            sidePaddingPx,
            scrollLeft: 20_000,
            viewportWidth,
            overscan: 4,
        })

        expect(result.endIndex).toBe(19)
        expect(result.startIndex).toBeLessThan(19)
    })

    it('handles zero overscan, zero/negative viewport, and item offset math safely', () => {
        expect(getThumbnailSidePaddingPx(20, 56)).toBe(0)
        expect(getThumbnailSidePaddingPx(-100, 56)).toBe(0)
        expect(getThumbnailItemOffsetPx(0, 68, 472)).toBe(472)
        expect(getThumbnailItemOffsetPx(3, 68, 472)).toBe(472 + 204)
        expect(getThumbnailItemOffsetPx(-2, 68, 472)).toBe(472)

        const zeroViewportWindow = calculateHorizontalVirtualWindow({
            totalCount: 50,
            itemSizePx: 56,
            gapPx: 12,
            sidePaddingPx: -10,
            scrollLeft: -50,
            viewportWidth: 0,
            overscan: 0,
        })
        expect(zeroViewportWindow).toEqual({
            startIndex: 0,
            endIndex: 0,
            stepPx: 68,
            totalWidthPx: 50 * 56 + 49 * 12,
        })
    })
})
