import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

/** Promise 形式的无 Shell 子进程调用。 */
const execFileAsync = promisify(execFile)

/** 本机路径选择器支持的实体类型。 */
export type LocalPathPickerKind = 'directory' | 'file'

/** 本机路径选择器的参数选项。 */
export interface LocalPathPickerOptions {
    /** 选择目标类型：目录或文件。 */
    kind: LocalPathPickerKind
    /** 原生弹窗中的提示文本。 */
    prompt?: string
    /** 当前已填写的路径，用于尽量定位初始打开目录（支持 ~ 前缀）。 */
    currentPath?: string
}

/**
 * 展开用户主目录前缀并解析为绝对路径。
 * @param input 原始输入路径。
 * @param homeDir 用户主目录路径。
 * @returns 规范化后的绝对路径；空白输入返回 null。
 */
function expandHomePath(input: string, homeDir: string): string | null {
    const trimmed = input.trim()
    if (!trimmed) return null
    if (trimmed === '~') return resolve(homeDir)
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return resolve(join(homeDir, trimmed.slice(2)))
    return isAbsolute(trimmed) ? resolve(trimmed) : null
}

/**
 * 检查给定路径是否为磁盘上存在的目录。
 * @param targetPath 待检查的绝对路径。
 * @returns 是目录时返回 true。
 */
function isExistingDirectory(targetPath: string): boolean {
    try {
        return existsSync(targetPath) && statSync(targetPath).isDirectory()
    }
    catch {
        return false
    }
}

/**
 * 根据当前输入路径推导原生选择器默认打开的目录。
 * 最多向上回溯两层父目录，确保未创建的 `~/.askx/bridge/codex-home` 或尚未存在的配置文件也能定位到就近目录。
 * @param currentPath 当前表单中的路径值。
 * @param homeDir 用户主目录，默认读取系统 homedir。
 * @returns 存在的初始目录路径；无法确定时返回 undefined。
 */
export function resolveDefaultPickerDirectory(currentPath?: string, homeDir = homedir()): string | undefined {
    if (!currentPath) return undefined
    const resolved = expandHomePath(currentPath, homeDir)
    if (!resolved) return undefined
    if (isExistingDirectory(resolved)) return resolved

    let cursor = resolved
    for (let depth = 0; depth < 2; depth += 1) {
        const parent = dirname(cursor)
        if (parent === cursor) break
        if (isExistingDirectory(parent)) return parent
        cursor = parent
    }
    return undefined
}

/**
 * 解析并校验系统原生路径选择器的输出。
 * @param output JXA 返回的 JSON 字符串。
 * @returns 规范化后的绝对路径；无输出时返回 null。
 */
export function parseSelectedLocalPath(output: string): string | null {
    const trimmed = output.trim()
    if (!trimmed) return null
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed === null) return null
    if (typeof parsed !== 'string' || !isAbsolute(parsed)) {
        throw new Error('系统路径选择器返回了无效路径。')
    }
    return resolve(parsed)
}

/** 创建 macOS 原生文件/目录选择器的 JXA 脚本，开启隐藏项展示以便选择 `~/.codex` 与 `~/.askx`。 */
function createMacOSPathPickerScript(kind: LocalPathPickerKind, prompt: string, defaultDirectory?: string): string {
    const defaultLocationLine = defaultDirectory
        ? `options.defaultLocation = Path(${JSON.stringify(defaultDirectory)})`
        : ''
    const method = kind === 'directory' ? 'chooseFolder' : 'chooseFile'
    return `
const app = Application.currentApplication()
app.includeStandardAdditions = true
const options = {
  withPrompt: ${JSON.stringify(prompt)},
  invisibles: true,
  multipleSelectionsAllowed: false,
}
${defaultLocationLine}
const selected = app.${method}(options)
JSON.stringify(selected ? selected.toString() : null)
`
}

/**
 * 通过本地 Node 进程打开系统原生目录或文件单选窗口。
 * @param options 路径选择器参数。
 * @returns 用户选择的绝对路径；取消时返回 null。
 */
export async function selectLocalPath(options: LocalPathPickerOptions): Promise<string | null> {
    if (process.platform !== 'darwin') {
        throw new Error('当前版本仅支持在 macOS 上使用原生路径选择器。')
    }
    const defaultPrompt = options.kind === 'directory' ? '选择文件夹' : '选择文件'
    const defaultDirectory = resolveDefaultPickerDirectory(options.currentPath)
    const script = createMacOSPathPickerScript(options.kind, options.prompt ?? defaultPrompt, defaultDirectory)
    try {
        const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
            encoding: 'utf8',
            maxBuffer: 1024 * 1024,
        })
        return parseSelectedLocalPath(stdout)
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/User canceled|用户已取消|-128/.test(message)) return null
        throw error
    }
}
