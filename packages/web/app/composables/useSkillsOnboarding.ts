import type { AskXConfig, RollbackResult } from '@askx/core'
import type {
    PlatformMutationPlan,
    PlatformMutationReceipt,
    UpsertUserPlatformInput,
} from '@askx/module-skills/platform-config-manager'
import type {
    EndpointLinkAction,
    EndpointLinkPlan,
    EndpointLinkReceipt,
    SkillDecision,
    SkillGroup,
    SkillManagementChoice,
    SkillPlatformId,
    SkillPlatformStatus,
    SkillsBatchMode,
    SkillsBatchPlan,
    SkillsBatchReceipt,
    SkillsBootstrap,
    SkillsConfigurationStrategy,
    SkillsRollbackPlan,
    SkillsScanReport,
} from '@askx/module-skills/skill-types'

/** Skills 引导流程请求错误使用的固定 Toast 标识。 */
const SKILLS_REQUEST_ERROR_TOAST_ID = 'skills-request-error'

/** 首次接入和管理页面状态。 */
export type SkillsViewState = 'loading' | 'platforms' | 'scan' | 'links' | 'confirm' | 'dashboard'

/** 批量导入平台配置单条输入。 */
export interface PlatformImportDraftEntry {
    /** 可选显式平台标识。 */
    id?: string
    /** 展示名称。 */
    name: string
    /** 平台 Skills 根目录。 */
    skillsDir: string
    /** 目录扫描布局。 */
    layout?: 'flat-with-local-subdir' | 'single-skill-root' | 'auto-root-or-children'
}

/**
 * 统一管理 `/skills-x` 页面的状态、两层 Agent 平台 CRUD、扫描接入向导与端点软链操作。
 * @param getSettings 读取当前工作台共享设置的函数。
 * @param onSettingsUpdated 设置同步后通知父级刷新的回调。
 * @returns 响应式状态与操作函数集合。
 */
export function useSkillsOnboarding(
    getSettings: () => AskXConfig | null,
    onSettingsUpdated: (value: AskXConfig) => void,
) {
    const { t } = useI18n()
    const toast = useToast()

    const state = ref<SkillsViewState>('loading')
    const flowMode = ref<SkillsBatchMode>('connect')
    const configurationStrategy = ref<SkillsConfigurationStrategy>('replace')
    const bootstrap = ref<SkillsBootstrap | null>(null)
    const selectedPlatforms = ref<SkillPlatformId[]>([])
    const selectedLinkPlatforms = ref<SkillPlatformId[]>([])
    const selectedTakeoverPlatforms = ref<SkillPlatformId[]>([])
    const linkSelectionInitialized = ref(false)
    const report = ref<SkillsScanReport | null>(null)
    const decisions = ref<SkillDecision[]>([])
    const managementChoices = ref<SkillManagementChoice[]>([])
    const plan = ref<SkillsBatchPlan | null>(null)
    const history = ref<SkillsBatchReceipt[]>([])
    const busy = ref(false)
    const setupOpen = ref(false)
    const linkOnlyFlow = ref(false)

    // 统一接入端软链操作弹层状态。
    const endpointLinkPlan = ref<EndpointLinkPlan | null>(null)
    const endpointLinkActionOpen = ref(false)

    // 平台配置新增/编辑弹层状态。
    const platformEditorOpen = ref(false)
    const editingPlatform = ref<SkillPlatformStatus | null>(null)
    const platformMutationPlan = ref<PlatformMutationPlan | null>(null)
    const pickingPlatformDirectory = ref(false)

    const hasSelectedSource = computed(() => selectedPlatforms.value.length > 0)
    const activeStep = computed(() => {
        if (linkOnlyFlow.value) return 0
        if (state.value === 'platforms') return 0
        if (state.value === 'scan') return 1
        if (flowMode.value === 'connect' && state.value === 'links') return 2
        return flowMode.value === 'connect' ? 3 : 2
    })
    const stepLabels = computed(() => linkOnlyFlow.value
        ? [t('skills.stepLinkConfirm')]
        : flowMode.value === 'connect'
            ? [t('skills.stepSource'), t('skills.stepScan'), t('skills.stepLink'), t('skills.stepConfirm')]
            : [t('skills.stepSource'), t('skills.stepScan'), t('skills.stepConfirm')])
    const setupTitle = computed(() => {
        if (linkOnlyFlow.value) return t('skills.bindPlatformLinkTitle')
        return t(flowMode.value === 'sync' ? 'skills.syncDialogTitle' : 'skills.setupDialogTitle')
    })

    /** 将服务端错误收口为当前路由语言的文案。 */
    function localizedRequestError(error: unknown, fallback = 'requestFailed'): string {
        const candidate = error as { statusCode?: number, response?: { status?: number }, data?: { statusMessage?: string, message?: string }, statusMessage?: string }
        if (candidate.statusCode === 409 || candidate.response?.status === 409) {
            return candidate.data?.statusMessage ?? candidate.statusMessage ?? t('skills.settingsConflict')
        }
        return candidate.data?.statusMessage ?? candidate.statusMessage ?? candidate.data?.message ?? t(`skills.${fallback}`)
    }

    /** 清除上一条 Skills 请求错误提示。 */
    function clearRequestError(): void {
        toast.dismiss(SKILLS_REQUEST_ERROR_TOAST_ID)
    }

    /** 使用全局 Toast 展示 Skills 请求错误。 */
    function notifyRequestError(error: unknown, fallback = 'requestFailed'): void {
        toast.error(localizedRequestError(error, fallback), { id: SKILLS_REQUEST_ERROR_TOAST_ID })
    }

    /** 为分组创建安全的默认决策。 */
    function defaultDecision(group: SkillGroup): SkillDecision {
        const source = group.locations.find(location => location.metadata.valid && !location.broken)
        if (group.recommendedAction === 'adopt' && source) return { kind: 'adopt', sourceLocationId: source.id, scope: source.importScope ?? 'shared' }
        if (group.recommendedAction === 'merge' && source) return { kind: 'merge', sourceLocationId: source.id, scope: source.importScope ?? 'shared' }
        return { kind: 'keep', groupId: group.id }
    }

    /** 从后端读取最新共享设置并同步通知外层容器。 */
    async function syncSettingsFromServer(): Promise<void> {
        const latest = await $fetch<AskXConfig>('/api/settings')
        onSettingsUpdated(latest)
    }

    /** 仅读取已完成事务历史。 */
    async function loadHistory(): Promise<void> {
        history.value = await $fetch<SkillsBatchReceipt[]>('/api/skills/history')
    }

    /** 根据 bootstrap 数据推导默认选中的平台来源列表。 */
    function resolveInitialSelectedPlatforms(boot: SkillsBootstrap): SkillPlatformId[] {
        const availableIds = new Set(boot.platforms.map(entry => entry.id))
        const preferred = boot.enabledPlatforms.length ? boot.enabledPlatforms : (getSettings()?.skills.platforms ?? [])
        return preferred.filter(id => availableIds.has(id))
    }

    /** 加载初始化状态、全部已注册平台及事务历史（不在 Dashboard 重复跑空扫描）。 */
    async function loadBootstrap(): Promise<void> {
        state.value = 'loading'
        clearRequestError()
        try {
            const nextBootstrap = await $fetch<SkillsBootstrap>('/api/skills/bootstrap')
            bootstrap.value = nextBootstrap
            selectedLinkPlatforms.value = []
            selectedTakeoverPlatforms.value = []
            linkSelectionInitialized.value = false
            selectedPlatforms.value = resolveInitialSelectedPlatforms(nextBootstrap)
            if (nextBootstrap.initialized) {
                await loadHistory()
                state.value = 'dashboard'
                setupOpen.value = false
            }
            else {
                report.value = null
                history.value = []
                state.value = 'platforms'
                await nextTick()
                setupOpen.value = true
            }
        }
        catch (error) {
            notifyRequestError(error, 'loadFailed')
            state.value = 'platforms'
        }
    }

    /** 文件更新、平台配置修改或备份操作后刷新管理面板状态。 */
    async function refreshManagedResources(): Promise<void> {
        try {
            const nextBootstrap = await $fetch<SkillsBootstrap>('/api/skills/bootstrap')
            bootstrap.value = nextBootstrap
            if (nextBootstrap.initialized) await loadHistory()
            await syncSettingsFromServer()
        }
        catch (error) {
            notifyRequestError(error, 'loadFailed')
        }
    }

    /** 执行只读扫描。 */
    async function scan(enterDecision = true): Promise<void> {
        report.value = await $fetch<SkillsScanReport>('/api/skills/scan', {
            method: 'POST',
            body: { platforms: selectedPlatforms.value },
        })
        decisions.value = report.value.groups.map(defaultDecision)
        managementChoices.value = []
        if (enterDecision) state.value = 'scan'
    }

    /** 保存本次导入策略并执行扫描。 */
    async function startFirstScan(strategy: 'merge' | 'replace'): Promise<void> {
        if (!getSettings() || !hasSelectedSource.value) return
        busy.value = true
        clearRequestError()
        try {
            flowMode.value = 'connect'
            configurationStrategy.value = strategy
            await scan(true)
        }
        catch (error) {
            notifyRequestError(error)
        }
        finally {
            busy.value = false
        }
    }

    /** 更新一个分组的用户决策。 */
    function updateDecision(groupId: string, decision: SkillDecision): void {
        const group = report.value?.groups.find(entry => entry.id === groupId)
        if (!group) return
        decisions.value = report.value!.groups.map(entry => entry.id === groupId
            ? decision
            : decisions.value.find(candidate => {
                if (candidate.kind === 'keep') return candidate.groupId === entry.id
                if (candidate.kind === 'archive') return candidate.locationIds.some(id => entry.locations.some(location => location.id === id))
                return entry.locations.some(location => location.id === candidate.sourceLocationId)
            }) ?? defaultDecision(entry))
        const selectedManagement = managementChoices.value.find(choice => choice.groupId === groupId)
        if (!selectedManagement || decision.kind === 'keep' || decision.kind === 'archive') {
            if (selectedManagement) updateManagement(groupId, undefined)
            return
        }
        const source = group.locations.find(location => location.id === decision.sourceLocationId)
        const compatible = (selectedManagement.action === 'initialize' && source?.managerState === 'unmanaged')
          || (selectedManagement.action === 'migrate-bobo' && source?.managerState === 'bobo-managed')
          || (selectedManagement.action === 'refresh' && source?.managerState === 'metadata-stale')
        if (!compatible) updateManagement(groupId, undefined)
    }

    /** 更新一个 Skill 的版本管理选择。 */
    function updateManagement(groupId: string, action: SkillManagementChoice['action'] | undefined): void {
        managementChoices.value = [
            ...managementChoices.value.filter(choice => choice.groupId !== groupId),
            ...(action ? [{ groupId, action }] : []),
        ]
    }

    /** 从扫描决策进入独立的软链接入选择步骤。 */
    function continueAfterScan(): void {
        if (flowMode.value === 'sync') {
            void preparePlan()
            return
        }
        if (!linkSelectionInitialized.value) {
            const supported = new Set(bootstrap.value?.platforms.filter(platform => platform.linkSupported).map(platform => platform.id) ?? [])
            selectedLinkPlatforms.value = selectedPlatforms.value.filter(platform => supported.has(platform))
            linkSelectionInitialized.value = true
        }
        state.value = 'links'
    }

    /** 基于最新 revision 生成后端批量计划。 */
    async function preparePlan(): Promise<void> {
        const settings = getSettings()
        if (!settings || !report.value) return
        busy.value = true
        clearRequestError()
        try {
            plan.value = await $fetch<SkillsBatchPlan>('/api/skills/plan', {
                method: 'POST',
                body: {
                    platforms: selectedPlatforms.value,
                    detectionFingerprint: report.value.fingerprint,
                    settingsRevision: settings.revision,
                    decisions: decisions.value,
                    managementChoices: managementChoices.value,
                    mode: flowMode.value,
                    configurationStrategy: configurationStrategy.value,
                    linkPlatforms: selectedLinkPlatforms.value,
                    takeoverPlatforms: selectedTakeoverPlatforms.value,
                },
            })
            state.value = 'confirm'
        }
        catch (error) {
            notifyRequestError(error)
        }
        finally {
            busy.value = false
        }
    }

    /** 应用经过展示和确认的批量计划（共享设置由后端原子同步）。 */
    async function applyPlan(): Promise<void> {
        if (!plan.value) return
        busy.value = true
        clearRequestError()
        try {
            await $fetch<SkillsBatchReceipt>('/api/skills/apply', {
                method: 'POST',
                body: { plan: plan.value, consent: { planHash: plan.value.hash, confirmedAt: new Date().toISOString() } },
            })
            setupOpen.value = false
            linkOnlyFlow.value = false
            state.value = 'dashboard'
        }
        catch (error) {
            notifyRequestError(error)
            busy.value = false
            return
        }
        try {
            await refreshManagedResources()
        }
        catch (error) {
            notifyRequestError(error, 'loadFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 恢复最近一次可回滚批次。 */
    async function rollbackTransaction(receiptId: string): Promise<void> {
        busy.value = true
        clearRequestError()
        try {
            const rollbackPlan = await $fetch<SkillsRollbackPlan>('/api/skills/rollback/plan', { method: 'POST', body: { receiptId } })
            const result = await $fetch<RollbackResult>('/api/skills/rollback', {
                method: 'POST',
                body: { plan: rollbackPlan, consent: { planHash: rollbackPlan.hash, confirmedAt: new Date().toISOString() } },
            })
            if (!result.rolledBack) throw new Error(result.warnings.join('\n'))
            await loadBootstrap()
            await syncSettingsFromServer()
        }
        catch (error) {
            notifyRequestError(error, 'restoreFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 从管理页重新扫描。 */
    async function rescanForManagement(): Promise<void> {
        busy.value = true
        clearRequestError()
        try {
            await scan(true)
            setupOpen.value = true
        }
        catch (error) {
            notifyRequestError(error)
        }
        finally {
            busy.value = false
        }
    }

    /** 从列表页打开添加或重新导入引导。 */
    function openSetup(strategy: 'merge' | 'replace' = 'merge'): void {
        linkOnlyFlow.value = false
        flowMode.value = 'connect'
        configurationStrategy.value = strategy
        if (bootstrap.value) selectedPlatforms.value = resolveInitialSelectedPlatforms(bootstrap.value)
        selectedLinkPlatforms.value = []
        selectedTakeoverPlatforms.value = []
        linkSelectionInitialized.value = false
        decisions.value = []
        managementChoices.value = []
        plan.value = null
        state.value = 'platforms'
        setupOpen.value = true
    }

    /** 只扫描并导入一个平台。 */
    async function openPlatformImport(platform: SkillPlatformId): Promise<void> {
        linkOnlyFlow.value = false
        busy.value = true
        clearRequestError()
        selectedPlatforms.value = [platform]
        selectedLinkPlatforms.value = []
        selectedTakeoverPlatforms.value = []
        linkSelectionInitialized.value = false
        flowMode.value = 'connect'
        configurationStrategy.value = 'merge'
        try {
            await scan(true)
            setupOpen.value = true
        }
        catch (error) {
            notifyRequestError(error)
        }
        finally {
            busy.value = false
        }
    }

    /** 为未接入平台发起仅绑定根目录软链的确认流程。 */
    async function openPlatformBind(platform: SkillPlatformId): Promise<void> {
        if (!getSettings()) return
        busy.value = true
        clearRequestError()
        selectedPlatforms.value = []
        selectedLinkPlatforms.value = [platform]
        selectedTakeoverPlatforms.value = []
        linkSelectionInitialized.value = false
        decisions.value = []
        managementChoices.value = []
        flowMode.value = 'connect'
        configurationStrategy.value = 'preserve'
        plan.value = null
        linkOnlyFlow.value = true
        try {
            report.value = await $fetch<SkillsScanReport>('/api/skills/scan', {
                method: 'POST',
                body: { platforms: [] },
            })
            state.value = 'links'
            if (report.value) setupOpen.value = true
            else linkOnlyFlow.value = false
        }
        catch (error) {
            linkOnlyFlow.value = false
            notifyRequestError(error, 'platformLinkActionFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 从最终确认返回上一步。 */
    function backFromConfirmation(): void {
        if (linkOnlyFlow.value) {
            setupOpen.value = false
            linkOnlyFlow.value = false
            plan.value = null
            state.value = 'dashboard'
            return
        }
        state.value = flowMode.value === 'connect' ? 'links' : 'scan'
    }

    /** 从决策页返回平台选择。 */
    function backToPlatformSelection(): void {
        linkOnlyFlow.value = false
        flowMode.value = 'connect'
        configurationStrategy.value = 'replace'
        if (bootstrap.value) selectedPlatforms.value = resolveInitialSelectedPlatforms(bootstrap.value)
        selectedLinkPlatforms.value = []
        selectedTakeoverPlatforms.value = []
        linkSelectionInitialized.value = false
        state.value = 'platforms'
    }

    /** 关闭引导弹层时恢复状态。 */
    function handleSetupClose(open: boolean): void {
        if (open || busy.value) return
        setupOpen.value = false
        linkOnlyFlow.value = false
        plan.value = null
        state.value = bootstrap.value?.initialized ? 'dashboard' : 'platforms'
    }

    /** 为指定平台（内置或自定义）生成暂停、恢复或移除绑定计划。 */
    async function prepareEndpointLinkAction(platform: SkillPlatformId, action: EndpointLinkAction): Promise<void> {
        const platformStatus = bootstrap.value?.platforms.find(entry => entry.id === platform)
        const existingBinding = bootstrap.value?.endpointBindings.find(entry => entry.platform === platform)
        if (action === 'resume' && !existingBinding && platformStatus?.skillsPathKind === 'symlink') {
            await openPlatformBind(platform)
            return
        }
        busy.value = true
        clearRequestError()
        try {
            endpointLinkPlan.value = await $fetch<EndpointLinkPlan>('/api/skills/platform-link/plan', {
                method: 'POST',
                body: { platform, action },
            })
            endpointLinkActionOpen.value = true
        }
        catch (error) {
            notifyRequestError(error, 'platformLinkActionFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 应用经过确认的接入端软链计划。 */
    async function applyEndpointLinkAction(): Promise<void> {
        if (!endpointLinkPlan.value) return
        busy.value = true
        clearRequestError()
        try {
            const receipt = await $fetch<EndpointLinkReceipt>('/api/skills/platform-link/apply', {
                method: 'POST',
                body: {
                    plan: endpointLinkPlan.value,
                    consent: { planHash: endpointLinkPlan.value.hash, confirmedAt: new Date().toISOString() },
                },
            })
            endpointLinkActionOpen.value = false
            endpointLinkPlan.value = null
            if (receipt.action === 'delete') toast.success(t('skills.endpointLinkDeleted'))
            else toast.success(t(receipt.action === 'resume' ? 'skills.platformLinkResumed' : 'skills.platformLinkSuspended'))
            await refreshManagedResources()
        }
        catch (error) {
            notifyRequestError(error, 'platformLinkActionFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 打开“新增自定义 Agent 平台”弹层。 */
    function openAddPlatform(): void {
        editingPlatform.value = null
        platformMutationPlan.value = null
        platformEditorOpen.value = true
    }

    /** 打开“编辑/覆盖平台配置”弹层。 */
    function openEditPlatform(platform: SkillPlatformStatus): void {
        editingPlatform.value = platform
        platformMutationPlan.value = null
        platformEditorOpen.value = true
    }

    /** 调起本地目录选择器并返回选中的第一个目录路径。 */
    async function pickPlatformDirectory(): Promise<string | null> {
        pickingPlatformDirectory.value = true
        clearRequestError()
        try {
            const result = await $fetch<{ directories: Array<{ name: string, path: string }> }>('/api/skills/folders/select', { method: 'POST' })
            return result.directories[0]?.path ?? null
        }
        catch (error) {
            notifyRequestError(error, 'folderSelectionFailed')
            return null
        }
        finally {
            pickingPlatformDirectory.value = false
        }
    }

    /** 生成新增或修改平台配置的计划。 */
    async function preparePlatformUpsertPlan(input: UpsertUserPlatformInput): Promise<void> {
        busy.value = true
        clearRequestError()
        try {
            platformMutationPlan.value = await $fetch<PlatformMutationPlan>('/api/skills/platforms/plan', {
                method: 'POST',
                body: { action: 'upsert', ...input },
            })
        }
        catch (error) {
            notifyRequestError(error, 'platformMutationFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 生成删除自定义平台或恢复内置平台默认路径的计划。 */
    async function preparePlatformRemovePlan(platformId: SkillPlatformId, action: 'remove' | 'reset-override'): Promise<void> {
        busy.value = true
        clearRequestError()
        try {
            platformMutationPlan.value = await $fetch<PlatformMutationPlan>('/api/skills/platforms/plan', {
                method: 'POST',
                body: { action, platformId },
            })
        }
        catch (error) {
            notifyRequestError(error, 'platformMutationFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 生成批量导入平台 JSON 的确认计划。 */
    async function preparePlatformImportPlan(entries: PlatformImportDraftEntry[]): Promise<void> {
        busy.value = true
        clearRequestError()
        try {
            platformMutationPlan.value = await $fetch<PlatformMutationPlan>('/api/skills/platforms/plan', {
                method: 'POST',
                body: { action: 'import', entries },
            })
        }
        catch (error) {
            notifyRequestError(error, 'platformMutationFailed')
        }
        finally {
            busy.value = false
        }
    }

    /** 确认并应用平台配置变更计划。 */
    async function applyPlatformMutation(): Promise<void> {
        if (!platformMutationPlan.value) return
        busy.value = true
        clearRequestError()
        try {
            const receipt = await $fetch<PlatformMutationReceipt>('/api/skills/platforms/apply', {
                method: 'POST',
                body: {
                    plan: platformMutationPlan.value,
                    consent: { planHash: platformMutationPlan.value.hash, confirmedAt: new Date().toISOString() },
                },
            })
            const addedIds = receipt.changes
                .filter(change => change.kind === 'user-create')
                .map(change => change.id)
            const removedIds = new Set(
                receipt.changes
                    .filter(change => change.kind === 'user-remove')
                    .map(change => change.id),
            )
            platformEditorOpen.value = false
            platformMutationPlan.value = null
            editingPlatform.value = null
            await refreshManagedResources()
            // 在配置引导过程中添加的新平台自动进入勾选集合，移除的平台自动取消勾选。
            if (addedIds.length || removedIds.size) {
                selectedPlatforms.value = [
                    ...selectedPlatforms.value.filter(id => !removedIds.has(id)),
                    ...addedIds.filter(id => !selectedPlatforms.value.includes(id)),
                ]
            }
            toast.success(t('skills.platformMutationSaved'))
        }
        catch (error) {
            notifyRequestError(error, 'platformMutationFailed')
        }
        finally {
            busy.value = false
        }
    }

    return {
        state,
        flowMode,
        configurationStrategy,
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
        scan,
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
    }
}
