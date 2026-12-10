/** 主线程发送给封面裁切 Worker 的任务消息。 */
export interface VideoThumbnailWorkerRequest {
    /** 本次裁切请求的递增编号。 */
    id: number
    /** 从视频帧解码得到的位图，通过 transferable 移交所有权。 */
    bitmap: ImageBitmap
    /** 目标封面宽度（像素）。 */
    width: number
    /** 目标封面高度（像素）。 */
    height: number
    /** 输出 JPEG 压缩质量，范围 0 到 1。 */
    quality: number
}

/** 封面裁切 Worker 返回给主线程的结果消息。 */
export interface VideoThumbnailWorkerResponse {
    /** 对应请求的递增编号。 */
    id: number
    /** 裁切并编码后的封面图片数据。 */
    blob?: Blob
    /** 裁切失败时的可读错误说明。 */
    error?: string
}

/** Worker 作用域的最小消息接口。 */
interface ThumbnailWorkerScope {
    /** 接收主线程发来的裁切请求。 */
    onmessage: ((event: MessageEvent<VideoThumbnailWorkerRequest>) => void) | null
    /** 将裁切结果回传给主线程。 */
    postMessage: (message: VideoThumbnailWorkerResponse) => void
}

/** 当前 Worker 全局消息通道。 */
const workerScope = self as unknown as ThumbnailWorkerScope

/** 在 Worker 中将视频帧按中心等比裁切并编码为缩略图。 */
workerScope.onmessage = async (event: MessageEvent<VideoThumbnailWorkerRequest>) => {
    const { id, bitmap, width, height, quality } = event.data
    let closed = false

    /** 释放移交到 Worker 的位图资源，避免显存泄漏。 */
    const closeBitmap = () => {
        if (closed) return
        closed = true
        bitmap.close()
    }

    try {
        if (!width || !height || !bitmap.width || !bitmap.height) {
            throw new Error('无效的视频帧或目标尺寸')
        }
        /** 离屏画布用于完成缩放与中心裁切。 */
        const canvas = new OffscreenCanvas(width, height)
        /** 2D 绘图上下文。 */
        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建离屏画布上下文')

        /** 按 cover 策略计算等比放大系数，填满目标区域并裁切多余边缘。 */
        const scale = Math.max(width / bitmap.width, height / bitmap.height)
        /** 缩放后的绘制宽度。 */
        const drawWidth = bitmap.width * scale
        /** 缩放后的绘制高度。 */
        const drawHeight = bitmap.height * scale
        context.drawImage(
            bitmap,
            (width - drawWidth) / 2,
            (height - drawHeight) / 2,
            drawWidth,
            drawHeight,
        )
        closeBitmap()

        /** 将裁切后的画布编码为 JPEG 封面。 */
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality })
        workerScope.postMessage({ id, blob })
    }
    catch (error) {
        closeBitmap()
        workerScope.postMessage({
            id,
            error: error instanceof Error ? error.message : '封面生成失败',
        })
    }
}
