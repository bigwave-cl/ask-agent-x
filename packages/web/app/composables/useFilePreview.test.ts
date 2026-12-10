import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getFilePreviewKind, useFilePreview } from './useFilePreview'

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('useFilePreview', () => {
    it.each([
        ['image', 'sample', 'image/png'],
        ['video', 'clip.MP4', 'application/octet-stream'],
        ['audio', 'sample.WAV', ''],
        ['file', 'README.md', 'text/markdown'],
        ['file', 'report.pdf', 'application/pdf'],
        ['file', 'report.png', 'application/pdf'],
    ] as const)('uses the %s preview kind for %s (%s)', (kind, name, mime) => {
        expect(getFilePreviewKind(new File(['sample'], name, { type: mime }))).toBe(kind)
    })

    it('opens local media and releases the previous URL on replacement, close and scope disposal', () => {
        vi.stubGlobal('document', {})
        /** 记录实际创建和撤销的对象 URL。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 记录预览卸载时归还的地址。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 模拟组件作用域。 */
        const scope = effectScope()
        /** 公共 Hook 直接消费原始文件。 */
        const preview = scope.run(useFilePreview)!
        /** 不同媒体依次复用预览入口。 */
        const image = new File(['media'], 'photo.png', { type: 'image/png' })
        /** 视频由文件后缀识别。 */
        const video = new File(['media'], 'clip.mp4')
        /** 音频由 MIME 识别。 */
        const audio = new File(['media'], 'voice', { type: 'audio/wav' })

        expect(preview.open(image)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: image, kind: 'image' })
        expect(preview.open(image)).toBe(true)
        expect(create).toHaveBeenCalledTimes(1)
        expect(preview.open(video)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: video, kind: 'video' })
        expect(create.mock.calls[1]?.[0]).toMatchObject({ type: 'video/mp4' })
        expect(revoke).toHaveBeenNthCalledWith(1, create.mock.results[0]!.value)

        preview.close()
        expect(preview.active.value).toBeNull()
        expect(revoke).toHaveBeenNthCalledWith(2, create.mock.results[1]!.value)

        expect(preview.open(audio)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: audio, kind: 'audio' })
        scope.stop()
        expect(preview.active.value).toBeNull()
        expect(revoke).toHaveBeenNthCalledWith(3, create.mock.results[2]!.value)
        expect(preview.open(audio)).toBe(false)
        expect(preview.download(audio)).toBe(false)
        expect(create).toHaveBeenCalledTimes(3)
    })

    it('opens ordinary files as file preview cards without creating media URLs and downloads independently', () => {
        vi.useFakeTimers()
        /** 浏览器下载通过原生链接完成。 */
        const link = { href: '', download: '', click: vi.fn(), remove: vi.fn() }
        /** 记录链接挂载和下载交接。 */
        const append = vi.fn()
        vi.stubGlobal('document', { createElement: () => link, body: { append } })
        /** 记录浏览器接收的文件。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 地址应在原生下载启动后再撤销。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 普通文件支持打开卡片预览，也支持手动下载。 */
        const preview = useFilePreview()
        /** 文件名需要在预览与下载时原样保留。 */
        const file = new File(['# 标题'], '说明文档.md', { type: 'text/markdown' })

        expect(preview.open(file)).toBe(true)
        expect(preview.active.value).toMatchObject({ file, kind: 'file', url: null, index: 0, total: 1 })
        expect(create).not.toHaveBeenCalled()

        expect(preview.download(file)).toBe(true)
        expect(create).toHaveBeenCalledExactlyOnceWith(file)
        expect(link.href).toBe(create.mock.results[0]!.value)
        expect(link.download).toBe(file.name)
        expect(append).toHaveBeenCalledWith(link)
        expect(link.click).toHaveBeenCalledOnce()
        expect(link.remove).toHaveBeenCalledOnce()
        expect(revoke).not.toHaveBeenCalled()
        vi.runAllTimers()
        expect(revoke).toHaveBeenCalledExactlyOnceWith(link.href)
    })

    it('navigates the captured group in order including ordinary files', () => {
        vi.stubGlobal('document', {})
        /** 组内文件按对象身份定位，同名文件也能独立切换。 */
        const first = new File(['first'], 'photo.png')
        /** 组内普通 Markdown 文件。 */
        const ordinary = new File(['# Notes'], 'notes.md')
        /** 与首项同名的图片文件。 */
        const selected = new File(['second'], 'photo.png')
        /** 组尾音频文件。 */
        const last = new File(['audio'], 'voice.wav')
        /** 打开后允许调用方继续改动原数组。 */
        const files = [first, ordinary, selected, last]
        /** 创建和撤销地址仅面向媒体文件。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 验证切换和关闭会及时回收对应地址。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 预览组由 Hook 持有。 */
        const preview = useFilePreview()

        expect(preview.openGroup(files, selected)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: selected, index: 2, total: 4 })
        /** 组内切换时复用条目列表，避免缩略图反复重建。 */
        const items = preview.items.value
        expect(items.map(({ file, kind }) => ({ file, kind }))).toEqual([
            { file: first, kind: 'image' },
            { file: ordinary, kind: 'file' },
            { file: selected, kind: 'image' },
            { file: last, kind: 'audio' },
        ])
        expect(create).toHaveBeenCalledOnce()
        files.reverse()

        /** 切换到普通文件时释放上一个图片 URL，不创建新媒体 URL。 */
        expect(preview.move(-1)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: ordinary, kind: 'file', url: null, index: 1, total: 4 })
        expect(revoke).toHaveBeenNthCalledWith(1, create.mock.results[0]!.value)
        expect(create).toHaveBeenCalledOnce()
        expect(preview.items.value).toBe(items)

        /** 切换到首项图片时按需创建 URL。 */
        expect(preview.move(-1)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: first, kind: 'image', index: 0, total: 4 })
        expect(preview.move(-1)).toBe(false)
        expect(create).toHaveBeenCalledTimes(2)

        expect(preview.goTo(3)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: last, kind: 'audio', index: 3, total: 4 })
        expect(preview.goTo(3)).toBe(true)
        expect(preview.goTo(4)).toBe(false)
        expect(preview.goTo(0.5)).toBe(false)
        expect(preview.items.value).toBe(items)
        expect(create).toHaveBeenCalledTimes(3)

        expect(preview.open(last)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: last, index: 0, total: 1 })
        expect(preview.items.value).toMatchObject([{ file: last, kind: 'audio' }])
        expect(preview.move(-1)).toBe(false)
        expect(create).toHaveBeenCalledTimes(3)
        preview.close()
        expect(preview.items.value).toEqual([])
        expect(preview.goTo(0)).toBe(false)
        expect(preview.move(1)).toBe(false)
        expect(revoke).toHaveBeenNthCalledWith(3, create.mock.results[2]!.value)
    })

    it('keeps the active preview when the start file or next URL is unavailable', () => {
        vi.stubGlobal('document', {})
        /** 默认从首个文件开始，支持普通文件作为起点。 */
        const ordinary = new File(['# readme'], 'README.md')
        /** 模拟无法创建地址的后一项媒体。 */
        const next = new File(['audio'], 'voice.wav')
        /** 组外文件无法作为起点。 */
        const missing = new File(['other'], 'other.png')
        /** 控制预览地址创建失败。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 失败时保留当前预览。 */
        const revoke = vi.spyOn(URL, 'revokeObjectURL')
        /** 预览组由 Hook 持有。 */
        const preview = useFilePreview()

        expect(preview.openGroup([ordinary, next])).toBe(true)
        /** 记录失败前已提交的预览状态。 */
        const active = preview.active.value
        expect(active).toMatchObject({ file: ordinary, kind: 'file', url: null, index: 0, total: 2 })
        expect(preview.openGroup([])).toBe(false)
        expect(preview.openGroup([next], missing)).toBe(false)
        expect(create).not.toHaveBeenCalled()

        create.mockImplementationOnce(() => { throw new Error('无法创建预览地址') })
        expect(preview.move(1)).toBe(false)
        expect(preview.active.value).toBe(active)
        expect(revoke).not.toHaveBeenCalled()
        expect(preview.move(1)).toBe(true)
        expect(preview.active.value).toMatchObject({ file: next, kind: 'audio', index: 1, total: 2 })
        preview.close()
    })

    it('does not create browser preview or download URLs during SSR', () => {
        vi.stubGlobal('document', undefined)
        /** Node 已提供对象 URL，服务端仍应跳过。 */
        const create = vi.spyOn(URL, 'createObjectURL')
        /** 服务端渲染时模拟调用。 */
        const preview = useFilePreview()
        /** 本地文件仅在浏览器里打开。 */
        const file = new File(['media'], 'photo.png', { type: 'image/png' })
        expect(preview.open(file)).toBe(false)
        expect(preview.openGroup([file])).toBe(false)
        expect(preview.download(file)).toBe(false)
        expect(create).not.toHaveBeenCalled()
    })
})
