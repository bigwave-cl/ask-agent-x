import {
    BridgeAttachmentError,
    decodeBridgeAttachmentName as decodeAttachmentName,
    openBridgeAttachment as openAttachment,
    resolveBridgeAttachments as resolveAttachments,
    saveBridgeAttachment as saveAttachment,
    type BridgeAttachmentScope,
    type OpenedBridgeAttachment,
} from '@askx/module-feishu-bridge/attachment-store'

/** 将模块层附件领域错误转换为 Nitro 标准 HTTP 错误。 */
function rethrowAsHttpError(error: unknown): never {
    if (error instanceof BridgeAttachmentError) {
        throw createError({
            statusCode: error.statusCode,
            statusMessage: error.message,
            data: { code: error.code },
        })
    }
    throw error
}

/**
 * 校验并解码跨请求传入的附件展示名称，存储时只使用服务端生成的 UUID。
 * @param raw URL 编码后的原始文件名。
 * @returns 校验通过的原始文件名。
 */
export function decodeBridgeAttachmentName(raw?: string): string {
    try {
        return decodeAttachmentName(raw)
    }
    catch (error) {
        rethrowAsHttpError(error)
    }
}

/**
 * 本地接收上传文件，以随机 ID 标识并纳入未提交保留期。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param name 经校验的展示文件名。
 * @param stream 二进制分块输入流。
 * @param contentLength 可选的声明字节长度。
 * @returns 已保存的附件标识和名称。
 */
export async function saveBridgeAttachment(
    stateDir: string,
    scope: BridgeAttachmentScope,
    name: string,
    stream: AsyncIterable<Uint8Array>,
    contentLength?: string,
) {
    try {
        return await saveAttachment(stateDir, scope, name, stream, contentLength)
    }
    catch (error) {
        rethrowAsHttpError(error)
    }
}

/**
 * 解析已验证会话可访问的附件，并返回提交确认操作。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param ids 待解析的附件 UUID 列表。
 * @returns 已解析的附件列表以及确认提交标记函数。
 */
export async function resolveBridgeAttachments(
    stateDir: string,
    scope: BridgeAttachmentScope,
    ids: readonly string[],
) {
    try {
        return await resolveAttachments(stateDir, scope, ids)
    }
    catch (error) {
        rethrowAsHttpError(error)
    }
}

/**
 * 在校验归属作用域与受控路径后，以不跟随符号链接的方式打开本地附件供预览或下载。
 * @param stateDir Bridge 状态根目录。
 * @param scope 所属群组、项目与会话身份。
 * @param id 服务端生成的附件 UUID。
 * @returns 已打开的只读文件句柄及展示元数据。
 */
export async function openBridgeAttachment(
    stateDir: string,
    scope: BridgeAttachmentScope,
    id: string,
): Promise<OpenedBridgeAttachment> {
    try {
        return await openAttachment(stateDir, scope, id)
    }
    catch (error) {
        rethrowAsHttpError(error)
    }
}
