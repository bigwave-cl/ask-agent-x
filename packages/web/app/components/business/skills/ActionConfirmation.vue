<script setup lang="ts">
import type { SkillDecision, SkillPlanOperation, SkillsBatchPlan } from '@askx/module-skills/skill-types'
import { getSkillPlatformPresentation } from '@/lib/skillPlatformPresentation'

/** 操作确认属性。 */
interface Props {
    /** 后端生成的不可变计划。 */
    plan: SkillsBatchPlan
}

const props = defineProps<Props>()
const { t } = useI18n()

/** 保存配置后会进入 AskX 统一源的 Skill 计划单元。 */
const acquiredSkillUnits = computed(() => props.plan.units.filter(unit => !['keep', 'archive'].includes(unit.decision.kind)))

/** 决策类型对应的翻译 key。 */
const decisionKeys: Record<SkillDecision['kind'], string> = {
    adopt: 'adopt',
    merge: 'merge',
    replace: 'replace',
    'rename-and-adopt': 'rename',
    keep: 'keep',
    archive: 'archive',
}

/** 将结构化计划操作转换为当前语言文案。 */
function operationText(operation: SkillPlanOperation): string {
    if (operation.kind === 'keep') return t(props.plan.mode === 'sync' ? 'skills.syncOperationKeep' : 'skills.operationKeep')
    if (operation.kind === 'archive') return t('skills.operationArchive', { path: operation.path })
    if (operation.kind === 'copy-canonical') return t('skills.operationCopy', { source: operation.sourcePath, target: operation.targetPath })
    if (operation.kind === 'bind-endpoint') {
        if (operation.action === 'keep-external') return t('skills.operationKeepExternal', { path: operation.path, currentTarget: operation.externalLinkTarget })
        if (operation.action === 'takeover') return t('skills.operationTakeoverExternal', { path: operation.path, currentTarget: operation.externalLinkTarget, target: operation.target })
        return t('skills.operationBind', { platform: operation.name || operation.platform, path: operation.path, target: operation.target })
    }
    if (operation.kind === 'select-source') return t(props.plan.mode === 'sync' ? 'skills.syncOperationSelectSource' : 'skills.operationSelectSource', { path: operation.sourcePath })
    if (operation.kind === 'replace') return t(props.plan.mode === 'sync' ? 'skills.syncOperationReplace' : 'skills.operationReplace', { path: operation.path })
    return t('skills.operationRename', { name: operation.name })
}
</script>

<template>
    <section class="grid gap-6">
        <header class="max-w-2xl">
            <Badge
                variant="secondary"
                class="mb-3 gap-1.5"
            >
                <Icon
                    name="askx-status:lock"
                    class="size-3.5"
                />{{ t('skills.transactional') }}
            </Badge>
            <h2 class="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
                {{ t(plan.mode === 'sync' ? 'skills.syncConfirmTitle' : 'skills.confirmTitle') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-muted-foreground">
                {{ t(plan.mode === 'sync' ? 'skills.syncConfirmDescription' : 'skills.confirmDescription') }}
            </p>
        </header>

        <div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
            <div class="grid gap-3">
                <article
                    v-if="plan.mode === 'connect'"
                    class="overflow-hidden rounded-2xl border border-primary/20 bg-primary/5"
                >
                    <header class="flex items-center justify-between gap-4 border-b border-primary/15 px-4 py-4 sm:px-5">
                        <div class="flex items-center gap-3">
                            <span class="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground"><Icon
                                name="askx-objects:branch"
                                class="size-4"
                            /></span><div><strong class="block text-sm">{{ t('skills.confirmPlatformsTitle') }}</strong><span class="text-xs text-muted-foreground">{{ t('skills.confirmPlatformsDescription') }}</span></div>
                        </div>
                        <Badge variant="secondary">
                            {{ plan.endpointOperations.length }}
                        </Badge>
                    </header>
                    <ul
                        v-if="plan.endpointOperations.length"
                        class="grid divide-y divide-primary/10"
                    >
                        <li
                            v-for="operation in plan.endpointOperations"
                            :key="operation.platform"
                            class="flex min-w-0 items-center gap-3 px-4 py-3 sm:px-5"
                        >
                            <span class="grid size-9 shrink-0 place-items-center rounded-xl border bg-card shadow-xs"><Icon
                                :name="getSkillPlatformPresentation(operation.platform, operation.name).icon"
                                class="size-4.5"
                                aria-hidden="true"
                            /></span>
                            <span class="min-w-0 flex-1"><strong class="block text-sm">{{ getSkillPlatformPresentation(operation.platform, operation.name).name }}</strong><Badge
                                v-if="operation.action === 'keep-external'"
                                variant="outline"
                                class="mt-1"
                            >{{ t('skills.externalLinkKeepExisting') }}</Badge><Badge
                                v-else-if="operation.action === 'takeover'"
                                variant="destructive"
                                class="mt-1"
                            >{{ t('skills.externalLinkTakeoverSelected') }}</Badge><code
                                class="mt-0.5 block truncate font-mono text-[9px] text-muted-foreground"
                                :title="operation.path"
                            >{{ operation.path }}</code><code
                                v-if="operation.externalLinkTarget"
                                class="mt-1 block truncate font-mono text-[9px] text-warning"
                                :title="operation.externalLinkTarget"
                            >{{ operation.externalLinkTarget }}</code></span>
                            <Icon
                                name="askx-navigation:arrow-right"
                                class="size-3.5 shrink-0 text-primary"
                                aria-hidden="true"
                            />
                            <code
                                class="max-w-[42%] truncate font-mono text-[9px] text-muted-foreground"
                                :title="operation.target"
                            >{{ operation.target }}</code>
                        </li>
                    </ul>
                    <p
                        v-else
                        class="px-5 py-5 text-sm text-muted-foreground"
                    >
                        {{ t('skills.confirmNoPlatforms') }}
                    </p>
                </article>
                <article
                    v-else
                    class="overflow-hidden rounded-2xl border border-primary/20 bg-primary/5 p-5"
                >
                    <div class="flex items-start gap-3">
                        <span class="grid size-8 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><Icon
                            name="askx-actions:flip-vertical"
                            class="size-4"
                        /></span><div>
                            <strong class="block text-sm">{{ t('skills.syncPlanTitle') }}</strong><p class="mt-1 text-xs leading-5 text-muted-foreground">
                                {{ t('skills.syncPlanDescription') }}
                            </p>
                        </div>
                    </div>
                </article>

                <article
                    v-if="acquiredSkillUnits.length"
                    class="overflow-hidden rounded-2xl border bg-background/70"
                >
                    <header class="flex items-center justify-between gap-4 border-b px-4 py-4 sm:px-5">
                        <div>
                            <strong class="block text-sm">{{ t('skills.confirmSkillsTitle') }}</strong><span class="text-xs text-muted-foreground">{{ t('skills.confirmSkillsDescription') }}</span>
                        </div>
                        <Badge variant="secondary">
                            {{ t('skills.confirmSkillsCount', { count: acquiredSkillUnits.length }) }}
                        </Badge>
                    </header>
                    <div class="divide-y">
                        <div
                            v-for="unit in acquiredSkillUnits"
                            :key="unit.id"
                            class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm sm:px-5"
                        >
                            <div class="flex min-w-0 items-center gap-2">
                                <strong class="truncate">{{ unit.skillName }}</strong>
                                <Badge variant="outline">
                                    {{ t(`skills.${decisionKeys[unit.decision.kind]}`) }}
                                </Badge>
                            </div>
                            <span class="truncate text-xs text-muted-foreground">{{ unit.operations.map(operationText).join(' · ') }}</span>
                        </div>
                    </div>
                </article>
            </div>

            <aside class="grid h-fit gap-3 rounded-2xl border bg-background/70 p-4 text-xs">
                <strong class="text-sm">{{ t('skills.confirmTechnicalDetails') }}</strong>
                <div class="grid gap-1">
                    <span class="text-muted-foreground">{{ t('skills.planHash') }}</span>
                    <code class="break-all font-mono text-[10px]">{{ plan.hash }}</code>
                </div>
                <div class="flex items-center justify-between">
                    <span class="text-muted-foreground">{{ t('skills.operationCount', { count: plan.units.length }) }}</span>
                    <span class="font-mono">{{ plan.manifestRevision }}</span>
                </div>
            </aside>
        </div>
    </section>
</template>
