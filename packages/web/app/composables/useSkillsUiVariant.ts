import type { AskxIconName } from '@/lib/iconCatalog'

/** Skills X 页面支持切换的界面架构与视觉风格标识。 */
export type SkillsUiVariant = 'orbital' | 'editorial' | 'bento'

/** 单个 Skills X 界面风格的描述元数据。 */
export interface SkillsUiVariantOption {
    /** 风格唯一标识。 */
    id: SkillsUiVariant
    /** 本地图标目录中的图标名称。 */
    icon: AskxIconName
    /** 风格名称对应的 i18n 键。 */
    nameKey: string
    /** 风格特点描述对应的 i18n 键。 */
    descKey: string
}

/** 供底部悬浮切换器消费的内置界面版本定义列表。 */
export const SKILLS_UI_VARIANTS: readonly SkillsUiVariantOption[] = [
    {
        id: 'orbital',
        icon: 'askx-objects:layers',
        nameKey: 'skills.styleOrbitalName',
        descKey: 'skills.styleOrbitalDesc',
    },
    {
        id: 'editorial',
        icon: 'askx-objects:layout',
        nameKey: 'skills.styleEditorialName',
        descKey: 'skills.styleEditorialDesc',
    },
    {
        id: 'bento',
        icon: 'askx-actions:sparkle',
        nameKey: 'skills.styleBentoName',
        descKey: 'skills.styleBentoDesc',
    },
] as const

const VALID_VARIANTS = new Set<SkillsUiVariant>(['orbital', 'editorial', 'bento'])

/** 解析合法的界面风格值，非法值自动回退至 `orbital`。 */
function normalizeVariant(candidate: unknown): SkillsUiVariant {
    return typeof candidate === 'string' && VALID_VARIANTS.has(candidate as SkillsUiVariant)
        ? (candidate as SkillsUiVariant)
        : 'orbital'
}

/**
 * 管理 `/skills-x` 页面的多套布局与美学版本切换状态。
 * 仅作用于前端会话视图展示（支持通过 URL query `?style=` 预览），不修改本地配置文件或 Core 设置。
 *
 * @returns 当前风格状态、切换函数与风格选项列表。
 */
export function useSkillsUiVariant() {
    const route = useRoute()
    const variant = ref<SkillsUiVariant>(normalizeVariant(route.query.style))

    watch(() => route.query.style, nextStyle => {
        if (typeof nextStyle === 'string' && VALID_VARIANTS.has(nextStyle as SkillsUiVariant)) {
            variant.value = nextStyle as SkillsUiVariant
        }
    })

    /** 切换当前界面视觉风格版本。 */
    function setVariant(next: SkillsUiVariant): void {
        variant.value = next
    }

    return {
        variant,
        setVariant,
        variants: SKILLS_UI_VARIANTS,
    }
}
