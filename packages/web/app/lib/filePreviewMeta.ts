import type { FilePreviewKind } from '@/composables/useFilePreview'

/** 每种预览大类在列表中使用的默认本地图标。 */
const defaultKindIcons: Readonly<Record<FilePreviewKind, string>> = {
    image: 'askx-objects:file-image',
    video: 'askx-objects:video',
    audio: 'askx-actions:play',
    file: 'askx-objects:file',
}

/** 普通文件常见扩展名对应的本地语义图标。 */
const ordinaryFileIcons: Readonly<Record<string, string>> = {
    md: 'askx-objects:file-markdown',
    mdx: 'askx-objects:file-markdown',
    json: 'askx-objects:file-json',
    jsonc: 'askx-objects:file-json',
    txt: 'askx-objects:file-text',
    csv: 'askx-objects:file-text',
    html: 'askx-objects:file-html',
    xml: 'askx-objects:file-html',
    vue: 'askx-objects:file-html',
    css: 'askx-objects:file-style',
    scss: 'askx-objects:file-style',
    less: 'askx-objects:file-style',
    sh: 'askx-objects:file-shell',
    bash: 'askx-objects:file-shell',
    zsh: 'askx-objects:file-shell',
    yaml: 'askx-objects:file-config',
    yml: 'askx-objects:file-config',
    toml: 'askx-objects:file-config',
    ini: 'askx-objects:file-config',
    env: 'askx-objects:file-config',
    ts: 'askx-objects:file-code',
    tsx: 'askx-objects:file-code',
    js: 'askx-objects:file-code',
    jsx: 'askx-objects:file-code',
    py: 'askx-objects:file-code',
    go: 'askx-objects:file-code',
    rs: 'askx-objects:file-code',
    java: 'askx-objects:file-code',
    sql: 'askx-objects:file-code',
}

/** 提取文件名的小写扩展名，用于语义图标与格式标签。 */
export function getPreviewFileExtension(name: string): string {
    return /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
}

/**
 * 解析文件在列表、缩略图条与全屏预览卡片中使用的本地图标。
 * @param name 文件名。
 * @param kind 归一化后的预览类型。
 * @returns AskX 本地图标名称。
 */
export function resolvePreviewFileIcon(name: string, kind: FilePreviewKind): string {
    if (kind !== 'file') return defaultKindIcons[kind]
    return ordinaryFileIcons[getPreviewFileExtension(name)] ?? defaultKindIcons.file
}

/**
 * 将字节数格式化为易读的文件大小文本。
 * @param bytes 文件字节数。
 * @returns 格式化后的大小字符串，未知时返回空串。
 */
export function formatPreviewFileSize(bytes?: number): string {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
    if (bytes === 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
    const value = bytes / (1024 ** exponent)
    return `${exponent === 0 ? Math.round(value) : value.toFixed(value >= 100 ? 0 : 1)} ${units[exponent]}`
}

/** 生成普通文件卡片上的格式标签（如 MD、PDF、FILE）。 */
export function getPreviewFileFormatLabel(name: string): string {
    const ext = getPreviewFileExtension(name)
    return ext ? ext.toUpperCase() : 'FILE'
}
