<script setup lang="ts">
import type { AskXConfig } from '@askx/core'
import type { EndpointLinkAction, SkillPlatformId, SkillPlatformStatus } from '@askx/module-skills/skill-types'
import { useSkillsOnboarding } from '@/composables/useSkillsOnboarding'
import { useSkillsUiVariant } from '@/composables/useSkillsUiVariant'

/** Skills 首次接入组件属性。 */
interface Props {
    /** 当前 CLI/Web 共享设置。 */
    settings: AskXConfig | null
}

const props = defineProps<Props>()
const emit = defineEmits<{ /** 平台选择保存后的新设置。 */ 'settings-updated': [value: AskXConfig] }>()
const { t } = useI18n()
const { variant } = useSkillsUiVariant()

const {
    state,
    flowMode,
    bootstrap,
    selectedPlatforms,
    selectedLinkPlatforms,
    selectedTakeoverPlatforms,
    hasSelectedSource,
    report,
    decisions,
    managementChoices,
    plan,
    history,
    busy,
    setupOpen,
    linkOnlyFlow,
    activeStep,
    stepLabels,
    setupTitle,
    endpointLinkPlan,
    endpointLinkActionOpen,
    platformEditorOpen,
    editingPlatform,
    platformMutationPlan,
    pickingPlatformDirectory,
    loadBootstrap,
    refreshManagedResources,
    startFirstScan,
    updateDecision,
    updateManagement,
    continueAfterScan,
    preparePlan,
    applyPlan,
    rollbackTransaction,
    rescanForManagement,
    openSetup,
    openPlatformImport,
    openPlatformBind,
    backFromConfirmation,
    backToPlatformSelection,
    handleSetupClose,
    prepareEndpointLinkAction,
    applyEndpointLinkAction,
    openAddPlatform,
    openEditPlatform,
    pickPlatformDirectory,
    preparePlatformUpsertPlan,
    preparePlatformRemovePlan,
    preparePlatformImportPlan,
    applyPlatformMutation,
} = useSkillsOnboarding(() => props.settings, value => emit('settings-updated', value))

/** 全部平台管理弹窗开关。 */
const platformManagerOpen = ref(false)
/** 从平台管理弹窗派生的二级确认弹层关闭后，是否自动返回平台管理弹窗。 */
const reopenManagerAfterSubDialog = ref(false)

/** 打开全部 Agent 平台管理弹窗。 */
function openPlatformManager(): void {
    platformManagerOpen.value = true
}

/** 从平台管理弹窗内发起新增自定义平台。 */
function handleManagerAddPlatform(): void {
    reopenManagerAfterSubDialog.value = true
    platformManagerOpen.value = false
    openAddPlatform()
}

/** 从平台管理弹窗内发起编辑或覆盖平台配置。 */
function handleManagerEditPlatform(platform: SkillPlatformStatus): void {
    reopenManagerAfterSubDialog.value = true
    platformManagerOpen.value = false
    openEditPlatform(platform)
}

/** 从平台管理弹窗内发起接入端软链停用、恢复或解绑操作。 */
async function handleManagerEndpointLinkAction(platform: SkillPlatformId, action: EndpointLinkAction): Promise<void> {
    reopenManagerAfterSubDialog.value = true
    platformManagerOpen.value = false
    await prepareEndpointLinkAction(platform, action)
    if (!endpointLinkActionOpen.value && reopenManagerAfterSubDialog.value) {
        reopenManagerAfterSubDialog.value = false
        if (!setupOpen.value) platformManagerOpen.value = true
    }
}

/** 从平台管理弹窗内发起单个平台导入。 */
async function handleManagerImport(platform: SkillPlatformId): Promise<void> {
    reopenManagerAfterSubDialog.value = false
    platformManagerOpen.value = false
    await openPlatformImport(platform)
}

/** 从平台管理弹窗内发起单个平台绑定。 */
async function handleManagerBind(platform: SkillPlatformId): Promise<void> {
    reopenManagerAfterSubDialog.value = false
    platformManagerOpen.value = false
    await openPlatformBind(platform)
}

watch([platformEditorOpen, endpointLinkActionOpen], ([editorOpen, linkOpen], [prevEditorOpen, prevLinkOpen]) => {
    const justClosed = (prevEditorOpen && !editorOpen) || (prevLinkOpen && !linkOpen)
    if (justClosed && !editorOpen && !linkOpen && reopenManagerAfterSubDialog.value) {
        reopenManagerAfterSubDialog.value = false
        platformManagerOpen.value = true
    }
})

watch(() => props.settings?.skills.platforms, platforms => {
    if (!platforms || !bootstrap.value) return
    if (bootstrap.value.enabledPlatforms.length) return
    if (state.value === 'platforms' && !selectedPlatforms.value.length) {
        const availableIds = new Set(bootstrap.value.platforms.map(entry => entry.id))
        selectedPlatforms.value = platforms.filter(id => availableIds.has(id))
    }
}, { deep: true })

onMounted(loadBootstrap)
</script>

<template>
    <div class="grid min-w-0 grid-cols-1 gap-7 pb-12 sm:pb-8">
        <header
            class="min-w-0"
            :class="variant === 'editorial'
                ? 'flex flex-col gap-5 pb-2 lg:flex-row lg:items-end lg:justify-between'
                : 'flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between'"
        >
            <div class="min-w-0 max-w-3xl">
                <CsWorkspacePageNav
                    icon="askx-objects:skills"
                    :label="t('skills.eyebrow')"
                />
                <h1
                    class="text-balance font-semibold"
                    :class="variant === 'editorial'
                        ? 'text-4xl tracking-[-0.055em] sm:text-5xl lg:text-6xl'
                        : 'text-3xl tracking-[-0.04em] sm:text-5xl'"
                >
                    {{ t('skills.managerTitle') }}
                </h1>
                <p class="mt-3.5 w-full text-sm leading-6 text-muted-foreground sm:text-base">
                    {{ t('skills.managerDescription') }}
                </p>
            </div>

            <div
                v-if="bootstrap"
                class="flex flex-wrap items-center gap-2.5 lg:shrink-0"
            >
                <Button
                    variant="outline"
                    :size="40"
                    :disabled="busy"
                    @click="openPlatformManager"
                >
                    <Icon name="askx-actions:settings" />
                    {{ t('skills.managePlatforms') }}
                </Button>
                <Button
                    :size="40"
                    :disabled="busy"
                    @click="openSetup(bootstrap.initialized ? 'merge' : 'replace')"
                >
                    <Icon :name="bootstrap.initialized ? 'askx-actions:upload' : 'askx-actions:adjust'" />
                    {{ bootstrap.initialized ? t('skills.addSkill') : t('skills.startSetup') }}
                </Button>
            </div>
        </header>

        <div
            v-if="state === 'loading' || !bootstrap"
            class="grid min-w-0 grid-cols-1 gap-4"
        >
            <Skeleton class="h-44 rounded-[28px]" />
            <div class="grid gap-4 sm:grid-cols-3">
                <Skeleton
                    v-for="index in 3"
                    :key="index"
                    class="h-32 rounded-2xl"
                />
            </div>
        </div>
        <template v-else>
            <BusSkillsOverview
                :bootstrap="bootstrap"
                :configured-platforms="bootstrap.enabledPlatforms.length ? bootstrap.enabledPlatforms : (props.settings?.skills.platforms ?? selectedPlatforms)"
                :variant="variant"
                :busy="busy"
                @action="openSetup(bootstrap.initialized ? 'merge' : 'replace')"
                @open-platform-manager="openPlatformManager"
                @add-platform="openAddPlatform"
            />

            <template v-if="bootstrap.initialized">
                <BusSkillsSystemSkillRepair
                    v-if="bootstrap.systemSkillHealth !== 'ready'"
                    :health="bootstrap.systemSkillHealth"
                    @repaired="refreshManagedResources"
                />
                <BusSkillsSkillManagerControl
                    :managed-skills="bootstrap.managedSkills"
                    :local-skills="bootstrap.localSkills ?? []"
                    :health="bootstrap.managedHealth"
                    :platforms="bootstrap.platforms"
                    :platform-health="bootstrap.platformHealth ?? []"
                    :variant="variant"
                    :busy="busy"
                    @add="openSetup('merge')"
                    @updated="refreshManagedResources"
                />
                <BusSkillsTransactionHistory
                    :receipts="history"
                    :variant="variant"
                    :busy="busy"
                    @rollback="rollbackTransaction"
                />
            </template>
            <BusSkillsEmptyState
                v-else
                :initialized="bootstrap.initialized"
                :variant="variant"
                @action="openSetup(bootstrap.initialized ? 'merge' : 'replace')"
            />

            <CsResponsiveOverlayDialogDrawer
                v-model:open="setupOpen"
                :title="setupTitle"
                :description="t(linkOnlyFlow ? 'skills.bindPlatformLinkDescription' : flowMode === 'sync' ? 'skills.syncDialogDescription' : 'skills.setupDialogDescription')"
                :dismissible="!busy"
                show-header
                :close-disabled="busy"
                :close-label="t('skills.closeSetup')"
                :dialog="{ content: { class: 'max-w-[calc(100vw-2rem)] sm:max-w-[min(72rem,calc(100vw-2rem))]' } }"
                :drawer="{ root: { handleOnly: true }, content: { class: '[&>div:first-child]:hidden' } }"
                header-class="px-4 py-4 sm:px-6 sm:py-4"
                body-class="p-4 pb-28 sm:p-6 sm:pb-28"
                footer-class="absolute inset-x-4 bottom-4 z-20 flex-row items-center justify-between gap-3 rounded-[28px] border bg-background/70 p-3 shadow-xl backdrop-blur-md sm:inset-x-6 sm:bottom-6 sm:justify-between"
                @close="handleSetupClose(false)"
            >
                <template #trigger>
                    <button
                        type="button"
                        tabindex="-1"
                        aria-hidden="true"
                        class="sr-only"
                    >
                        {{ t('skills.startSetup') }}
                    </button>
                </template>

                <template #header>
                    <div class="flex w-full min-w-0 justify-start pr-7 sm:pr-10">
                        <div class="flex max-w-full items-center rounded-full border bg-card p-1.5 shadow-sm">
                            <div
                                v-for="(label, index) in stepLabels"
                                :key="label"
                                class="flex min-w-0 items-center"
                            >
                                <span
                                    class="flex min-w-0 items-center gap-2 rounded-full px-3 py-2 text-xs transition"
                                    :class="index === activeStep ? 'bg-primary text-ds-text-white' : index < activeStep ? 'text-primary' : 'text-muted-foreground'"
                                ><span class="grid size-5 shrink-0 place-items-center rounded-full border border-current/30 font-mono text-[9px]">{{ index < activeStep ? '✓' : index + 1 }}</span><span class="truncate">{{ label }}</span></span>
                                <Icon
                                    v-if="index < stepLabels.length - 1"
                                    name="askx-navigation:chevron-right"
                                    class="mx-1 size-3 shrink-0 text-muted-foreground/40"
                                />
                            </div>
                        </div>
                    </div>
                </template>

                <BusSkillsPlatformSelection
                    v-if="state === 'platforms'"
                    v-model:selected="selectedPlatforms"
                    :platforms="bootstrap.platforms"
                    :busy="busy"
                    @add-platform="openAddPlatform"
                    @edit-platform="openEditPlatform"
                />
                <BusSkillsScanResult
                    v-else-if="state === 'scan' && report"
                    :report="report"
                    :decisions="decisions"
                    :management-choices="managementChoices"
                    :mode="flowMode"
                    @update-decision="updateDecision"
                    @update-management="updateManagement"
                    @rescan="rescanForManagement"
                />
                <BusSkillsPlatformLinkSelection
                    v-else-if="state === 'links' && report"
                    v-model:selected="selectedLinkPlatforms"
                    v-model:takeover="selectedTakeoverPlatforms"
                    :platforms="bootstrap.platforms"
                    :canonical-skills-dir="bootstrap.canonicalSkillsDir"
                    :source-platforms="report.platforms"
                    :busy="busy"
                />
                <BusSkillsActionConfirmation
                    v-else-if="state === 'confirm' && plan"
                    :plan="plan"
                />
                <template #footer>
                    <template v-if="state === 'platforms'">
                        <p
                            v-if="!hasSelectedSource"
                            class="text-sm text-destructive"
                        >
                            {{ t('skills.mustSelectSource') }}
                        </p>
                        <p
                            v-else
                            class="flex items-center gap-2 text-xs text-muted-foreground"
                        >
                            <Icon
                                name="askx-status:lock"
                                class="size-3.5 text-primary"
                            />{{ t('skills.transactional') }}
                        </p>
                        <div class="flex flex-wrap items-center justify-end gap-2">
                            <Button
                                v-if="bootstrap.initialized"
                                variant="outline"
                                :size="48"
                                :disabled="!hasSelectedSource || busy"
                                @click="startFirstScan('replace')"
                            >
                                <Icon name="askx-actions:refresh" />{{ t('skills.reimportFromSources') }}
                            </Button>
                            <Button
                                :size="48"
                                :disabled="!hasSelectedSource || busy"
                                @click="startFirstScan(bootstrap.initialized ? 'merge' : 'replace')"
                            >
                                <Icon
                                    name="askx-actions:upload"
                                    :class="['size-4', { 'animate-pulse': busy }]"
                                />
                                {{ busy ? t('skills.scanning') : t(bootstrap.initialized ? 'skills.scanAndAdd' : 'skills.startScan') }}
                            </Button>
                        </div>
                    </template>

                    <template v-else-if="state === 'scan'">
                        <Button
                            variant="ghost"
                            :size="48"
                            @click="backToPlatformSelection"
                        >
                            <Icon name="askx-navigation:arrow-left" />{{ t('skills.back') }}
                        </Button>
                        <Button
                            :size="48"
                            :disabled="busy"
                            @click="continueAfterScan"
                        >
                            <Icon name="askx-navigation:arrow-right" />{{ busy ? t('skills.preparing') : t(flowMode === 'sync' ? 'skills.preparePlan' : 'skills.continueToLinks') }}
                        </Button>
                    </template>

                    <template v-else-if="state === 'links'">
                        <Button
                            variant="ghost"
                            :size="48"
                            @click="linkOnlyFlow ? handleSetupClose(false) : state = 'scan'"
                        >
                            <Icon name="askx-navigation:arrow-left" />{{ t(linkOnlyFlow ? 'common.cancel' : 'skills.back') }}
                        </Button>
                        <Button
                            :size="48"
                            :disabled="busy"
                            @click="preparePlan"
                        >
                            <Icon name="askx-navigation:arrow-right" />{{ busy ? t('skills.preparing') : t('skills.preparePlan') }}
                        </Button>
                    </template>

                    <template v-else-if="state === 'confirm'">
                        <Button
                            variant="ghost"
                            :size="48"
                            :disabled="busy"
                            @click="backFromConfirmation"
                        >
                            <Icon name="askx-navigation:arrow-left" />{{ t(linkOnlyFlow ? 'common.cancel' : 'skills.back') }}
                        </Button>
                        <Button
                            :size="48"
                            :disabled="busy"
                            @click="applyPlan"
                        >
                            <Icon
                                name="askx-status:loading"
                                :class="{ 'animate-spin': busy }"
                            />{{ busy ? t(flowMode === 'sync' ? 'skills.syncApplying' : 'skills.applying') : t(flowMode === 'sync' ? 'skills.saveSyncResult' : 'skills.apply') }}
                        </Button>
                    </template>
                </template>
            </CsResponsiveOverlayDialogDrawer>

            <BusSkillsPlatformManagerDialog
                v-model:open="platformManagerOpen"
                :bootstrap="bootstrap"
                :configured-platforms="bootstrap.enabledPlatforms.length ? bootstrap.enabledPlatforms : (props.settings?.skills.platforms ?? selectedPlatforms)"
                :busy="busy"
                @platform-action="handleManagerImport"
                @platform-bind="handleManagerBind"
                @endpoint-link-action="handleManagerEndpointLinkAction"
                @add-platform="handleManagerAddPlatform"
                @edit-platform="handleManagerEditPlatform"
            />

            <BusSkillsPlatformLinkAction
                v-model:open="endpointLinkActionOpen"
                :plan="endpointLinkPlan"
                :busy="busy"
                @confirm="applyEndpointLinkAction"
            />

            <BusSkillsPlatformEditorDialog
                v-model:open="platformEditorOpen"
                :platform="editingPlatform"
                :plan="platformMutationPlan"
                :has-active-binding="Boolean(editingPlatform && bootstrap.endpointBindings.some(binding => binding.platform === editingPlatform!.id))"
                :busy="busy"
                :picking-directory="pickingPlatformDirectory"
                :pick-directory="pickPlatformDirectory"
                @prepare-upsert="preparePlatformUpsertPlan"
                @prepare-remove="preparePlatformRemovePlan"
                @prepare-import="preparePlatformImportPlan"
                @clear-plan="platformMutationPlan = null"
                @confirm="applyPlatformMutation"
            />
        </template>

        <BusSkillsStyleSwitcher v-model="variant" />
    </div>
</template>
