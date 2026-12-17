<script setup lang="ts">
import type { ManagedPlatformHealth, ManagedSkillHealth, ManagedSkillRecord, SkillPlatformStatus, ManagedLocalSkillRecord } from '@askx/module-skills/skill-types'
import type { SkillsUiVariant } from '@/composables/useSkillsUiVariant'
import Tabs from '@/components/ui/tabs/Tabs.vue'
import TabsList from '@/components/ui/tabs/TabsList.vue'
import TabsTrigger from '@/components/ui/tabs/TabsTrigger.vue'

/** Skill 资源管理分栏属性。 */
interface Props {
    /** 统一源中的全部 Skill。 */
    managedSkills: ManagedSkillRecord[]
    /** 本地专属 Skill。 */
    localSkills: ManagedLocalSkillRecord[]
    /** Skill 健康状态。 */
    health: ManagedSkillHealth[]
    /** 平台预检测结果。 */
    platforms: SkillPlatformStatus[]
    /** 平台软链健康状态。 */
    platformHealth: ManagedPlatformHealth[]
    /** 当前页面布局风格。 */
    variant?: SkillsUiVariant
    /** 是否存在其他写操作。 */
    busy: boolean
}

const props = withDefaults(defineProps<Props>(), { variant: 'orbital' })
const emit = defineEmits<{ /** 打开添加 Skill 流程。 */ add: [], /** 资源更新完成。 */ updated: [] }>()
const { t } = useI18n()
/** 当前资源视图。 */
const activeTab = ref<'shared' | 'local' | 'stats'>('shared')
/** 普通共享 Skill，不把系统 Manager 当作用户资源展示。 */
const sharedSkills = computed(() => props.managedSkills.filter(skill => skill.kind !== 'system'))
/** 普通共享 Skill 对应的健康状态。 */
const sharedHealth = computed(() => {
    const ids = new Set(sharedSkills.value.map(skill => skill.id))
    return props.health.filter(item => ids.has(item.skillId))
})
</script>

<template>
    <section class="grid min-w-0 grid-cols-1 gap-4">
        <Tabs
            v-model="activeTab"
            class="min-w-0 max-w-full"
            :class="variant === 'editorial'
                ? 'border-b border-border bg-transparent pb-2'
                : variant === 'bento'
                    ? 'rounded-[22px] border bg-card p-2 shadow-sm'
                    : 'rounded-[22px] bg-card/80 p-2 shadow-sm ring-1 ring-ds-border-subtle-5 backdrop-blur-sm'"
        >
            <TabsList
                variant="segment"
                size="40"
                shape="regular"
                scrollable
                class="gap-1.5 bg-transparent p-0 [&_[data-slot=tabs-indicator]]:border [&_[data-slot=tabs-indicator]]:border-ds-fill-brand-transparent-20 [&_[data-slot=tabs-indicator]]:bg-ds-fill-brand-transparent-10 [&_[data-slot=tabs-indicator]]:shadow-none"
                :aria-label="t('skills.resourceTabs')"
            >
                <TabsTrigger
                    value="shared"
                    class="px-2.5 data-active:!text-ds-text-brand sm:px-4 md:px-5"
                >
                    <Icon name="askx-objects:skills" />{{ t('skills.sharedSkillsTab') }}
                    <span class="rounded-full bg-ds-fill-bw-transparent-5 px-1.5 py-0.5 font-mono text-[10px] leading-none text-ds-text-helper">{{ sharedSkills.length }}</span>
                </TabsTrigger>
                <TabsTrigger
                    value="local"
                    class="px-2.5 data-active:!text-ds-text-brand sm:px-4 md:px-5"
                >
                    <Icon name="askx-objects:file" />{{ t('skills.localSkillsTab') }}
                    <span class="rounded-full bg-ds-fill-bw-transparent-5 px-1.5 py-0.5 font-mono text-[10px] leading-none text-ds-text-helper">{{ localSkills.length }}</span>
                </TabsTrigger>
                <TabsTrigger
                    value="stats"
                    class="px-2.5 data-active:!text-ds-text-brand sm:px-4 md:px-5"
                >
                    <Icon name="askx-objects:layers" />{{ t('skills.statsTab') }}
                </TabsTrigger>
            </TabsList>
        </Tabs>

        <BusSkillsSkillList
            v-show="activeTab === 'shared'"
            :managed-skills="sharedSkills"
            :health="sharedHealth"
            :platforms="platforms"
            :platform-health="platformHealth"
            :variant="variant"
            :busy="busy"
            @add="emit('add')"
            @updated="emit('updated')"
        />
        <BusSkillsSkillList
            v-show="activeTab === 'local'"
            scope="local"
            :managed-skills="localSkills"
            :health="[]"
            :platforms="platforms"
            :platform-health="platformHealth"
            :variant="variant"
            :busy="busy"
            @updated="emit('updated')"
        />
        <BusSkillsSkillStats
            v-show="activeTab === 'stats'"
            :active="activeTab === 'stats'"
            :shared-total="sharedSkills.length + localSkills.length"
            @updated="emit('updated')"
        />
    </section>
</template>
