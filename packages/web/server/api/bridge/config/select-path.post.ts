import { z } from 'zod'
import { selectLocalPath } from '../../../utils/localPathPicker.js'

/** 路径选择器请求参数校验模式。 */
const selectPathRequestSchema = z.object({
    kind: z.enum(['directory', 'file']),
    currentPath: z.string().max(1024).optional(),
    field: z.enum(['codexHome', 'authFile', 'configFile']).optional(),
})

/** 各字段对应的原生选择器弹窗提示文本。 */
const FIELD_PROMPTS: Record<'codexHome' | 'authFile' | 'configFile', string> = {
    codexHome: '选择 Codex Home 目录',
    authFile: '选择 Codex 认证文件 (auth.json)',
    configFile: '选择 Codex 配置文件 (config.toml)',
}

/** 打开本机目录或文件选择器，为桥接设置返回用户选择的本地路径。 */
export default defineEventHandler(async event => {
    const parsed = selectPathRequestSchema.safeParse(await readBody(event))
    if (!parsed.success) {
        throw createError({ statusCode: 400, statusMessage: '路径选择器请求参数无效。' })
    }
    const { kind, currentPath, field } = parsed.data
    try {
        const prompt = field ? FIELD_PROMPTS[field] : undefined
        const path = await selectLocalPath({ kind, currentPath, prompt })
        return { path }
    }
    catch (error) {
        const message = error instanceof Error ? error.message : '无法打开路径选择器。'
        throw createError({ statusCode: 400, statusMessage: message })
    }
})
