import type { SkillPlatformId } from '@askx/module-skills/skill-types'
import type { AskxIconName } from './iconCatalog'

/** Agent 平台在界面中的品牌信息。 */
export interface SkillPlatformPresentation {
    /** 面向用户的平台名称。 */
    name: string
    /** 平台对应的本地品牌图标（严格受限于 askxIconCatalog）。 */
    icon: AskxIconName
}

/** 具备专属本地品牌 SVG 资产的内置平台展示映射。 */
export const skillPlatformPresentations: Record<string, SkillPlatformPresentation> = {
    codex: { name: 'ChatGPT / Codex', icon: 'askx-platforms:chatgpt-codex' },
    claude: { name: 'Claude / Claude Code', icon: 'askx-platforms:claude-code' },
    cursor: { name: 'Cursor', icon: 'askx-platforms:cursor' },
}

/**
 * 获取扫描位置或平台卡片对应的本地品牌图标与展示名称。
 * 未知内置平台与用户自定义平台统一回退至本地 `askx-objects:agent` 图标。
 *
 * @param platform 平台标识或 `askx` 内部源标识。
 * @param fallbackName 来自平台目录的权威展示名称。
 * @returns 平台名称和本地图标。
 */
export function getSkillPlatformPresentation(
    platform: SkillPlatformId | 'askx',
    fallbackName?: string,
): SkillPlatformPresentation {
    if (platform === 'askx') return { name: fallbackName || 'AskX', icon: 'askx-objects:skills' }
    const builtin = skillPlatformPresentations[platform]
    if (builtin) {
        return {
            name: fallbackName || builtin.name,
            icon: builtin.icon,
        }
    }
    return {
        name: fallbackName || platform,
        icon: 'askx-objects:agent',
    }
}
