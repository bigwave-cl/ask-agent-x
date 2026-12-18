<script setup lang="ts">
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import { ScrollArea } from '@/components/ui/scroll-area'
import type { ConfirmController } from '@/composables/useConfirm'
import { useConfirm } from '@/composables/useConfirm'
import { useBridgeServiceControl } from '@/composables/useBridgeServiceControl'
import { useCopyText } from '@/composables/useCopyText'
import { filterBridgeLogEntries, parseBridgeLogLine, type BridgeLogLevel, type BridgeLogLevelFilter } from './bridgeLogParser'

/** 飞书可编辑配置，不包含凭据引用。 */
interface FeishuDraft {
    /** 凭据来源。 */
    source: 'openclaw' | 'custom'
    /** 应用编号。 */
    appId: string
    /** 私聊管理员。 */
    adminOpenId?: string
    /** 服务端是否持有密钥。 */
    hasSecret?: boolean
}

/** 桥接持久化配置主体。 */
interface BridgeConfigBody {
    /** 工作时间。 */
    workTime: { mode: 'always' | 'windows', window: { start: string, end: string }, outsideWindow: 'stop-service' }
    /** 桥接专用 Codex 运行目录。 */
    paths: { codexHome: string, authFile: string, configFile: string }
    /** 飞书设置。 */
    feishu: FeishuDraft
}

/** 设置响应。 */
interface Config {
    /** 乐观锁版本。 */
    revision: number
    /** 已保存但运行时应用失败。 */
    applicationError?: string
    /** 设置内容。 */
    bridge: BridgeConfigBody
}

/** 四分区设置导航标识。 */
type SettingsSection = 'server' | 'worktime' | 'paths' | 'feishu'

/** Codex 路径字段标识。 */
type PathFieldKey = 'codexHome' | 'authFile' | 'configFile'

/** 服务操作与确认文案使用相同动作键。 */
type ServiceAction = 'start' | 'stop' | 'restart' | 'update'

/** 飞书连接校验内联反馈状态。 */
type ConnectionTestState = 'idle' | 'ok' | 'error'

/** 面板开关。 */
const open = defineModel<boolean>('open', { default: false })
/** 退场动画完成后通知动态宿主释放实例。 */
const emit = defineEmits<{ afterClose: [] }>()

/** 翻译入口。 */
const { t, locale } = useI18n()
const toast = useToast()

/** 服务端配置草稿。 */
const config = ref<Config | null>(null)
/** 最近一次从服务端加载或成功保存的基线快照，用于脏检查与放弃更改。 */
const savedSnapshot = ref<BridgeConfigBody | null>(null)

/** 当前设置区与共享服务状态 owner。 */
const { status, statusIndicator, refreshStatus, settingsTab } = useBridgeServiceControl()
const serviceLastError = computed(() => status.value?.lastError)
/** 使用共享状态 owner 提供的准确运行状态文案。 */
const serverStatusLabel = computed(() => t(statusIndicator.value.labelKey))
/** 按界面语言显示本次飞书连接成功收发的时间。 */
const messageTimeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'medium' }))

/** 四分区设置导航状态，与共享 settingsTab 保持双向兼容。 */
const activeSection = ref<SettingsSection>('server')

watch(settingsTab, value => {
    if (value === 'service') activeSection.value = 'server'
    else if (value === 'feishu') activeSection.value = 'feishu'
    else if (activeSection.value !== 'worktime' && activeSection.value !== 'paths') activeSection.value = 'worktime'
}, { immediate: true })

/** 切换设置分区并同步共享控制器状态。 */
function selectSection(section: SettingsSection): void {
    activeSection.value = section
    settingsTab.value = section === 'server' ? 'service' : section === 'feishu' ? 'feishu' : 'config'
}

/** 密钥仅暂存内存。 */
const secret = ref('')
/** 检测到的应用。 */
const accounts = ref<{ appId: string, name: string }[]>([])
/** 操作进行状态。 */
const busy = ref(false)
/** 正在打开本机原生选择器的路径字段。 */
const pickingField = ref<PathFieldKey | null>(null)
/** 飞书连接测试结果。 */
const connectionTestState = ref<ConnectionTestState>('idle')

/** 原始运行日志行。 */
const logs = ref<string[]>([])
/** 日志读取与筛选控制状态。 */
const logLimit = ref<40 | 200>(40)
const logLevelFilter = ref<BridgeLogLevelFilter>('all')
const logKeyword = ref('')
const autoFollow = ref(true)
const logsLoading = ref(false)
const logsScrollRef = ref<{ getViewportElement?: () => HTMLElement | null } | null>(null)

/** 面板与日志异步请求的生命周期失效序号。 */
let generation = 0
let logsGeneration = 0
/** 当前服务操作或配置保存的确认框。 */
let confirmation: ConfirmController | undefined

/** 深拷贝桥接配置主体，确保草稿与基线快照隔离。 */
function cloneBridgeConfig(source: BridgeConfigBody): BridgeConfigBody {
    return JSON.parse(JSON.stringify(source)) as BridgeConfigBody
}

/** 规范化路径草稿，用于比较和提交。 */
function normalizePaths(paths: BridgeConfigBody['paths']): BridgeConfigBody['paths'] {
    return {
        codexHome: paths.codexHome.trim(),
        authFile: paths.authFile.trim(),
        configFile: paths.configFile.trim(),
    }
}

/** 规范化飞书草稿，用于比较和提交。 */
function normalizeFeishu(feishu: FeishuDraft) {
    return {
        source: feishu.source,
        appId: feishu.appId.trim(),
        adminOpenId: (feishu.adminOpenId ?? '').trim(),
    }
}

/** 工作时间草稿是否有未保存变更。 */
const isWorkTimeDirty = computed(() => {
    if (!config.value || !savedSnapshot.value) return false
    return JSON.stringify(config.value.bridge.workTime) !== JSON.stringify(savedSnapshot.value.workTime)
})

/** Codex 路径草稿是否有未保存变更。 */
const isPathsDirty = computed(() => {
    if (!config.value || !savedSnapshot.value) return false
    return JSON.stringify(normalizePaths(config.value.bridge.paths)) !== JSON.stringify(normalizePaths(savedSnapshot.value.paths))
})

/** 飞书配置草稿（含未保存的新密钥）是否有变更。 */
const isFeishuDirty = computed(() => {
    if (!config.value || !savedSnapshot.value) return false
    return JSON.stringify(normalizeFeishu(config.value.bridge.feishu)) !== JSON.stringify(normalizeFeishu(savedSnapshot.value.feishu)) || Boolean(secret.value)
})

/** 当前服务端共享的 config patch（workTime + paths）是否有待保存改动。 */
const isConfigPatchDirty = computed(() => isWorkTimeDirty.value || isPathsDirty.value)

/** 当前浏览分区的表单自身是否可放弃更改。 */
const canDiscardCurrent = computed(() => {
    if (activeSection.value === 'worktime') return isWorkTimeDirty.value
    if (activeSection.value === 'paths') return isPathsDirty.value
    if (activeSection.value === 'feishu') return isFeishuDirty.value
    return false
})

/** 当前激活保存按钮是否可提交。 */
const canSaveCurrent = computed(() => {
    if (!config.value || busy.value) return false
    if (activeSection.value === 'feishu') return isFeishuDirty.value
    if (activeSection.value === 'worktime' || activeSection.value === 'paths') return isConfigPatchDirty.value
    return false
})

/** V2 柔彩四分类导航定义（含桌面徽章色与移动端短标签）。 */
const navigationItems = computed<Array<{
    id: SettingsSection
    label: string
    mobileLabel: string
    subtitle: string
    icon: string
    chipClass: string
    dirty: boolean
}>>(() => [
    {
        id: 'server',
        label: t('bridge.tabServer'),
        mobileLabel: t('bridge.tabServerShort'),
        subtitle: t('bridge.serviceControlDescription'),
        icon: 'askx-objects:layers',
        chipClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
        dirty: false,
    },
    {
        id: 'worktime',
        label: t('bridge.tabWorkTime'),
        mobileLabel: t('bridge.tabWorkTime'),
        subtitle: t('bridge.workTimeDescription'),
        icon: 'askx-objects:schedule',
        chipClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-300',
        dirty: isWorkTimeDirty.value,
    },
    {
        id: 'paths',
        label: t('bridge.tabCodexPaths'),
        mobileLabel: t('bridge.tabCodexPaths'),
        subtitle: t('bridge.pathsDescription'),
        icon: 'askx-objects:folder',
        chipClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-300',
        dirty: isPathsDirty.value,
    },
    {
        id: 'feishu',
        label: t('bridge.tabFeishu'),
        mobileLabel: t('bridge.tabFeishu'),
        subtitle: t('bridge.feishuDescription'),
        icon: 'askx-objects:chat',
        chipClass: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300',
        dirty: isFeishuDirty.value,
    },
])

/** 当前激活分区的标题与副标题元信息。 */
const activeSectionMeta = computed(() => {
    return navigationItems.value.find(item => item.id === activeSection.value) ?? navigationItems.value[0]!
})

/** 三个 Codex 路径字段的参数化配置，复用同一套输入与纯图标选择器渲染。 */
const pathFields = computed<Array<{
    key: PathFieldKey
    kind: 'directory' | 'file'
    label: string
    badge: string
    placeholder: string
    hint: string
    buttonLabel: string
    icon: string
}>>(() => [
    {
        key: 'codexHome',
        kind: 'directory',
        label: t('bridge.codexHome'),
        badge: t('bridge.directoryBadge'),
        placeholder: t('bridge.codexHomePlaceholder'),
        hint: t('bridge.codexHomeHint'),
        buttonLabel: t('bridge.chooseDirectory'),
        icon: 'askx-objects:folder-open',
    },
    {
        key: 'authFile',
        kind: 'file',
        label: t('bridge.authFile'),
        badge: t('bridge.readOnly'),
        placeholder: t('bridge.authFilePlaceholder'),
        hint: t('bridge.authFileHint'),
        buttonLabel: t('bridge.chooseFile'),
        icon: 'askx-objects:file-config',
    },
    {
        key: 'configFile',
        kind: 'file',
        label: t('bridge.configFile'),
        badge: t('bridge.readOnly'),
        placeholder: t('bridge.configFilePlaceholder'),
        hint: t('bridge.configFileHint'),
        buttonLabel: t('bridge.chooseFile'),
        icon: 'askx-objects:file-config',
    },
])

/** 解析并清洗 ANSI 后的日志列表。 */
const parsedLogs = computed(() => logs.value.map((line, index) => parseBridgeLogLine(line, index)))

/** 按级别和关键字筛选后的日志列表。 */
const filteredLogs = computed(() => filterBridgeLogEntries(parsedLogs.value, logLevelFilter.value, logKeyword.value))

/** 日志级别筛选按钮配置。 */
const logFilterOptions = computed<Array<{ value: BridgeLogLevelFilter, label: string }>>(() => [
    { value: 'all', label: t('bridge.logsFilterAll') },
    { value: 'error', label: 'ERROR' },
    { value: 'warn', label: 'WARN' },
    { value: 'info', label: 'INFO' },
])

/** 根据日志级别返回徽章与正文样式。 */
function getLogLevelClass(level: BridgeLogLevel): { badge: string, text: string } {
    if (level === 'error') return { badge: 'bg-rose-500/20 text-rose-300 border-rose-400/30', text: 'text-rose-200' }
    if (level === 'warn') return { badge: 'bg-amber-500/20 text-amber-300 border-amber-400/30', text: 'text-amber-100' }
    if (level === 'info') return { badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30', text: 'text-slate-100' }
    if (level === 'debug') return { badge: 'bg-sky-500/20 text-sky-300 border-sky-400/30', text: 'text-slate-300' }
    return { badge: 'bg-slate-700/70 text-slate-300 border-slate-600/60', text: 'text-slate-200' }
}

/** 将日志滚动视口拉到最新底部。 */
async function scrollLogsToBottom(): Promise<void> {
    await nextTick()
    const viewport = logsScrollRef.value?.getViewportElement?.()
    if (viewport) viewport.scrollTop = viewport.scrollHeight
}

/** 读取配置与服务状态。 */
async function load(): Promise<void> {
    const current = ++generation
    try {
        const settings = await $fetch<Config>('/api/bridge/config')
        if (current !== generation || !open.value) return
        config.value = settings
        savedSnapshot.value = cloneBridgeConfig(settings.bridge)
        connectionTestState.value = 'idle'
    }
    catch {
        if (current === generation) toast.error(t('bridge.loadError'))
    }
}

/** 读取最近运行日志，响应失效时丢弃结果。 */
async function loadLogs(): Promise<void> {
    const current = ++logsGeneration
    logsLoading.value = true
    try {
        const result = await $fetch<{ file: string, lines: string[] }>(`/api/bridge/logs?limit=${logLimit.value}`)
        if (current === logsGeneration && open.value && activeSection.value === 'server') {
            logs.value = result.lines
            if (autoFollow.value) void scrollLogsToBottom()
        }
    }
    catch {
        if (current === logsGeneration) toast.error(t('bridge.logsLoadError'))
    }
    finally {
        if (current === logsGeneration) logsLoading.value = false
    }
}

/** 切换日志展示行数（40 / 200）并重新拉取。 */
function toggleLogLimit(): void {
    logLimit.value = logLimit.value === 40 ? 200 : 40
    void loadLogs()
}

/** 切换自动跟随最新日志并在开启时立即滚到底部。 */
function toggleAutoFollow(): void {
    autoFollow.value = !autoFollow.value
    if (autoFollow.value) void scrollLogsToBottom()
}

/** 复制清洗后的当前可见日志。 */
async function copyLogs(): Promise<void> {
    const content = filteredLogs.value.map(item => item.cleanRaw).join('\n')
    if (!content) return
    const ok = await useCopyText(content)
    if (ok) toast.success(t('bridge.logsCopied'))
    else toast.error(t('bridge.logsCopyFailed'))
}

/** 说明飞书接收权的变化，确认后才执行操作。 */
function action(name: ServiceAction): void {
    if (!config.value || busy.value) return
    confirmation?.destroy()
    confirmation = useConfirm({
        title: t(`bridge.${name}`),
        desc: t(`bridge.serviceConfirmation.${name}`),
        cancelText: t('common.cancel'),
        okText: t(`bridge.${name}`),
        onOk: done => runServiceAction(name, done),
    })
}

/** 即时服务控制只使用已保存版本。 */
async function runServiceAction(name: ServiceAction, done: () => void): Promise<void> {
    if (!config.value || busy.value) return
    busy.value = true
    const current = generation
    try {
        await $fetch('/api/bridge/action', { method: 'POST', body: { action: name, revision: config.value.revision, confirmation: true } })
        if (current === generation) await refreshStatus(true)
        if (current === generation) {
            done()
            toast.success(t('bridge.actionApplied'))
            if (activeSection.value === 'server') void loadLogs()
        }
    }
    catch {
        if (current === generation) await refreshStatus(true)
        if (current === generation) toast.error(t('bridge.loadError'))
    }
    finally {
        if (current === generation) busy.value = false
    }
}

/** 打开本机原生目录或文件选择器回填路径字段；取消时不报错并保留原草稿。 */
async function choosePath(field: PathFieldKey, kind: 'directory' | 'file'): Promise<void> {
    if (!config.value || pickingField.value || busy.value) return
    pickingField.value = field
    const current = generation
    try {
        const result = await $fetch<{ path: string | null }>('/api/bridge/config/select-path', {
            method: 'POST',
            body: {
                kind,
                field,
                currentPath: config.value.bridge.paths[field],
            },
        })
        if (current !== generation || !open.value || !config.value) return
        if (result.path) config.value.bridge.paths[field] = result.path
    }
    catch {
        if (current === generation) toast.error(t('bridge.pathSelectError'))
    }
    finally {
        if (current === generation) pickingField.value = null
    }
}

/** 检测本机 OpenClaw 应用，不读取密钥。 */
async function detect(): Promise<void> {
    const current = generation
    try {
        const result = await $fetch<{ accounts: { appId: string, name: string }[] }>('/api/bridge/feishu/import')
        if (current !== generation) return
        accounts.value = result.accounts
        if (config.value && result.accounts[0]) {
            config.value.bridge.feishu.appId = result.accounts[0].appId
            connectionTestState.value = 'idle'
        }
        if (!result.accounts.length) toast.error(t('bridge.noAccounts'))
    }
    catch {
        if (current === generation) toast.error(t('bridge.loadError'))
    }
}

/** 验证飞书草稿连接，不保存配置。 */
async function testConnection(): Promise<void> {
    if (!config.value || busy.value) return
    busy.value = true
    connectionTestState.value = 'idle'
    const current = generation
    try {
        await $fetch('/api/bridge/feishu/test', {
            method: 'POST',
            body: {
                ...config.value.bridge.feishu,
                adminOpenId: config.value.bridge.feishu.adminOpenId?.trim() || undefined,
                hasSecret: undefined,
                appSecret: secret.value || undefined,
            },
        })
        if (current === generation) {
            connectionTestState.value = 'ok'
            toast.success(t('bridge.connectionOk'))
        }
    }
    catch {
        if (current === generation) {
            connectionTestState.value = 'error'
            toast.error(t('bridge.connectionFailed'))
        }
    }
    finally {
        if (current === generation) busy.value = false
    }
}

/** 放弃当前分区的本地草稿改动，恢复最近已保存状态。 */
function discardChanges(): void {
    if (!config.value || !savedSnapshot.value || busy.value) return
    if (activeSection.value === 'worktime') {
        config.value.bridge.workTime = cloneBridgeConfig(savedSnapshot.value).workTime
    }
    else if (activeSection.value === 'paths') {
        config.value.bridge.paths = cloneBridgeConfig(savedSnapshot.value).paths
    }
    else if (activeSection.value === 'feishu') {
        config.value.bridge.feishu = cloneBridgeConfig(savedSnapshot.value).feishu
        secret.value = ''
        connectionTestState.value = 'idle'
    }
}

/** 保存当前区配置，冲突时保留本地草稿并提示。 */
function save(): void {
    if (!config.value || busy.value || !canSaveCurrent.value) return
    confirmation?.destroy()
    confirmation = useConfirm({
        title: t('bridge.saveRestartTitle'),
        desc: t('bridge.saveRestartConfirm'),
        cancelText: t('common.cancel'),
        okText: t('bridge.save'),
        onOk: done => saveConfirmed(done),
    })
}

/** 保存确认后的配置并按需应用服务重启。 */
async function saveConfirmed(done: () => void): Promise<void> {
    if (!config.value || busy.value) return
    busy.value = true
    const current = generation
    const submittedSecret = secret.value
    const submittedGroup = activeSection.value === 'feishu' ? 'feishu' : 'config'
    const normalizedCurrentPaths = normalizePaths(config.value.bridge.paths)
    /** 仅快照本次提交区块，另一区块始终保留本地未提交草稿。 */
    const submittedBlock = JSON.stringify(submittedGroup === 'config'
        ? { workTime: config.value.bridge.workTime, paths: normalizedCurrentPaths }
        : config.value.bridge.feishu)
    const { source, appId, adminOpenId } = config.value.bridge.feishu
    const configPatch = submittedGroup === 'config'
        ? { workTime: cloneBridgeConfig(config.value.bridge).workTime, paths: normalizedCurrentPaths }
        : undefined
    try {
        const result = await $fetch<Config>('/api/bridge/config', {
            method: 'PUT',
            body: {
                revision: config.value.revision,
                patch: configPatch ?? { feishu: { source, appId, adminOpenId: adminOpenId?.trim() || undefined } },
                appSecret: submittedGroup === 'feishu' && secret.value ? secret.value : undefined,
            },
        })
        if (current !== generation) return
        if (config.value) {
            config.value.revision = result.revision
            if (!savedSnapshot.value) savedSnapshot.value = cloneBridgeConfig(result.bridge)
            if (submittedGroup === 'config') {
                savedSnapshot.value.workTime = cloneBridgeConfig(result.bridge).workTime
                savedSnapshot.value.paths = cloneBridgeConfig(result.bridge).paths
                const currentBlock = JSON.stringify({ workTime: config.value.bridge.workTime, paths: normalizePaths(config.value.bridge.paths) })
                if (currentBlock === submittedBlock) {
                    config.value.bridge.workTime = result.bridge.workTime
                    config.value.bridge.paths = result.bridge.paths
                }
            }
            else {
                savedSnapshot.value.feishu = cloneBridgeConfig(result.bridge).feishu
                if (JSON.stringify(config.value.bridge.feishu) === submittedBlock) {
                    config.value.bridge.feishu = result.bridge.feishu
                }
            }
        }
        if (submittedGroup === 'feishu' && secret.value === submittedSecret) secret.value = ''
        if (result.applicationError) toast.error(t('bridge.savedApplyFailed'))
        else toast.success(t('bridge.saved'))
        await refreshStatus(true)
        if (current === generation && !result.applicationError) done()
    }
    catch (error) {
        if (current !== generation) return
        const code = (error as { statusCode?: number }).statusCode
        if (code === 409) toast.error(t('bridge.draftConflict'))
        else toast.error(t('bridge.loadError'))
    }
    finally {
        if (current === generation) busy.value = false
    }
}

watch(open, value => {
    secret.value = ''
    busy.value = false
    pickingField.value = null
    connectionTestState.value = 'idle'
    accounts.value = []
    logs.value = []
    logKeyword.value = ''
    logLevelFilter.value = 'all'
    generation += 1
    logsGeneration += 1
    confirmation?.destroy()
    confirmation = undefined
    if (value) {
        void load()
        if (activeSection.value === 'server') void loadLogs()
    }
    else {
        config.value = null
        savedSnapshot.value = null
    }
}, { immediate: true })

watch(activeSection, value => {
    if (value === 'server' && open.value) void loadLogs()
})

watch([logLevelFilter, logKeyword], () => {
    if (autoFollow.value && activeSection.value === 'server') void scrollLogsToBottom()
})

onUnmounted(() => {
    generation += 1
    logsGeneration += 1
    confirmation?.destroy()
    confirmation = undefined
    secret.value = ''
})
</script>

<template>
    <CsResponsiveOverlayDialogDrawer
        v-model:open="open"
        :title="t('bridge.settingsTitle')"
        :description="t('bridge.settingsDescription')"
        :show-header="{ desktop: false, mobile: true }"
        :show-close="{ desktop: false, mobile: true }"
        :body-scrollable="false"
        :dialog="{ content: { class: 'bridge-mint-theme h-[min(41rem,90dvh)] max-h-[min(41rem,90dvh)] rounded-[28px] border border-bridge-ink/10 bg-[#f6fcff] shadow-[0_26px_68px_-20px_rgba(14,116,144,0.26)] sm:max-w-[840px] dark:border-white/12 dark:bg-[#112030]' } }"
        :drawer="{ content: { class: 'bridge-mint-theme h-[90dvh] max-h-[90dvh] rounded-t-[28px] border-t border-bridge-ink/10 bg-[#f6fcff] dark:border-white/12 dark:bg-[#112030]' } }"
        shell-class="h-full min-h-0 bg-transparent"
        header-class="border-b border-bridge-ink/8 bg-[#effaf8]/85 px-4 py-3.5 dark:border-white/8 dark:bg-[#0d1926]/85"
        body-class="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:flex-row"
        footer-class="shrink-0 border-t border-bridge-ink/8 bg-[#f6fcff]/90 px-4 py-3 sm:px-6 dark:border-white/8 dark:bg-[#112030]/90"
        close-button-class="right-3.5 top-3 h-9 w-9 rounded-full text-bridge-muted hover:bg-bridge-ink/6 hover:text-bridge-ink"
        :close-label="t('common.close')"
        @after-close="!open && emit('afterClose')"
    >
        <template #default="{ close }">
            <!-- 桌面端左侧 V2 海盐果冻柔彩导航栏 -->
            <aside class="hidden shrink-0 flex-col justify-between border-r border-bridge-ink/8 bg-gradient-to-b from-[#effaf8] to-[#eaf6fd] p-3.5 md:flex md:w-[208px] dark:border-white/8 dark:from-[#0d1926] dark:to-[#0f1e2e]">
                <div>
                    <div class="mb-3.5 flex items-center gap-2.5 px-1.5 py-1">
                        <div class="grid size-7 shrink-0 place-items-center rounded-[9px] bg-gradient-to-br from-emerald-500 to-sky-500 text-[11px] font-extrabold text-white shadow-[0_6px_14px_-5px_rgba(16,185,129,0.75)]">
                            AX
                        </div>
                        <div class="min-w-0">
                            <p class="truncate text-xs font-bold leading-tight text-bridge-ink">
                                AskX Relay
                            </p>
                            <p class="truncate text-[11px] text-bridge-muted">
                                {{ t('bridge.serviceSettings') }}
                            </p>
                        </div>
                    </div>

                    <nav
                        :aria-label="t('bridge.settingsTabs')"
                        class="space-y-1"
                    >
                        <button
                            v-for="item in navigationItems"
                            :key="item.id"
                            type="button"
                            class="flex h-10 w-full items-center gap-2.5 rounded-[14px] border px-2.5 text-left text-[13px] font-semibold transition-all"
                            :class="activeSection === item.id
                                ? 'border-bridge-ink/8 bg-card text-bridge-ink shadow-[0_8px_20px_-12px_rgba(14,165,233,0.35)] dark:border-white/10'
                                : 'border-transparent text-bridge-muted hover:bg-card/55 hover:text-bridge-ink'"
                            @click="selectSection(item.id)"
                        >
                            <span
                                class="grid size-6 shrink-0 place-items-center rounded-lg"
                                :class="item.chipClass"
                            >
                                <Icon
                                    :name="item.icon"
                                    class="size-3.5"
                                />
                            </span>
                            <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                            <span
                                v-if="item.dirty"
                                class="size-1.5 shrink-0 rounded-full bg-amber-500"
                                :aria-label="t('bridge.unsavedChanges')"
                            />
                        </button>
                    </nav>
                </div>

                <!-- 左下角服务脉搏状态卡 -->
                <div class="rounded-2xl border border-bridge-ink/8 bg-card/85 px-3 py-2.5 shadow-[0_6px_18px_-14px_rgba(14,116,144,0.3)] dark:border-white/8">
                    <p class="text-[11px] font-semibold text-bridge-muted">
                        {{ t('bridge.status') }}
                    </p>
                    <div
                        class="mt-1 flex items-center gap-2 text-xs font-semibold text-bridge-ink"
                        role="status"
                        :aria-label="serverStatusLabel"
                    >
                        <span
                            class="size-2 shrink-0 rounded-full"
                            :class="statusIndicator.colorClass"
                            aria-hidden="true"
                        />
                        <span class="truncate">{{ serverStatusLabel }}</span>
                    </div>
                </div>
            </aside>

            <!-- 移动端顶部 4 等分胶囊导航（固定于滚动内容外部，390px 下零裁切） -->
            <nav
                :aria-label="t('bridge.settingsTabs')"
                class="grid shrink-0 grid-cols-4 gap-1.5 border-b border-bridge-ink/8 bg-[#effaf8]/85 px-3 py-2.5 md:hidden dark:border-white/8 dark:bg-[#0d1926]/85"
            >
                <button
                    v-for="item in navigationItems"
                    :key="item.id"
                    type="button"
                    class="relative inline-flex h-9 min-w-0 items-center justify-center rounded-full px-1.5 text-xs font-semibold transition-all"
                    :class="activeSection === item.id
                        ? 'bg-bridge-accent text-bridge-accent-fg shadow-[0_4px_12px_-4px_rgba(16,185,129,0.5)]'
                        : 'bg-card/80 text-bridge-muted hover:text-bridge-ink'"
                    @click="selectSection(item.id)"
                >
                    <span class="truncate">{{ item.mobileLabel }}</span>
                    <span
                        v-if="item.dirty"
                        class="ml-1 size-1.5 shrink-0 rounded-full"
                        :class="activeSection === item.id ? 'bg-amber-200' : 'bg-amber-500'"
                    />
                </button>
            </nav>

            <!-- 右侧内容面板 -->
            <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <!-- 桌面端右侧分区抬头与圆形关闭按钮 -->
                <div class="hidden shrink-0 items-start justify-between gap-4 px-6 pb-2.5 pt-5 md:flex">
                    <div class="min-w-0">
                        <h2 class="truncate text-base font-bold text-bridge-ink">
                            {{ activeSectionMeta.label }}
                        </h2>
                        <p class="mt-0.5 truncate text-xs text-bridge-muted">
                            {{ activeSectionMeta.subtitle }}
                        </p>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        :size="36"
                        square
                        class="size-8 shrink-0 rounded-full text-bridge-muted hover:bg-bridge-ink/6 hover:text-bridge-ink"
                        :aria-label="t('common.close')"
                        @click="close"
                    >
                        <Icon
                            name="askx-actions:close"
                            class="size-3.5"
                        />
                    </Button>
                </div>

                <template v-if="config">
                    <!-- 分区 1：服务与日志（外层固定 flex 容器 + 内部日志单滚动条，避免双滚动条） -->
                    <div
                        v-if="activeSection === 'server'"
                        class="flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden px-4 pb-4 pt-2 sm:px-6 sm:pb-5"
                    >
                        <section class="shrink-0 space-y-3 rounded-[18px] border border-bridge-ink/8 bg-card p-4 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] dark:border-white/8">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <h3 class="text-sm font-semibold text-bridge-ink">
                                        {{ t('bridge.serviceControl') }}
                                    </h3>
                                </div>
                                <span
                                    class="inline-flex h-7 items-center gap-2 rounded-full bg-[#eef8f9] px-3 text-xs font-semibold text-bridge-ink dark:bg-[#102030]"
                                    role="status"
                                    :aria-label="serverStatusLabel"
                                >
                                    <span
                                        class="size-2 shrink-0 rounded-full"
                                        :class="statusIndicator.colorClass"
                                        aria-hidden="true"
                                    />
                                    {{ serverStatusLabel }}
                                </span>
                            </div>

                            <dl
                                v-if="status?.runtimeStatus === 'running'"
                                class="grid grid-cols-1 gap-2 sm:grid-cols-2"
                            >
                                <div class="rounded-xl bg-[#eef8f9] px-3 py-2 dark:bg-[#102030]">
                                    <dt class="text-[11px] font-medium text-bridge-muted">
                                        {{ t('bridge.messaging.lastReceivedAt') }}
                                    </dt>
                                    <dd class="mt-0.5 text-xs font-medium text-bridge-ink">
                                        <time
                                            v-if="status.lastReceivedAt"
                                            :datetime="status.lastReceivedAt"
                                        >{{ messageTimeFormat.format(new Date(status.lastReceivedAt)) }}</time>
                                        <template v-else>
                                            {{ t('bridge.messaging.noActivity') }}
                                        </template>
                                    </dd>
                                </div>
                                <div class="rounded-xl bg-[#eef8f9] px-3 py-2 dark:bg-[#102030]">
                                    <dt class="text-[11px] font-medium text-bridge-muted">
                                        {{ t('bridge.messaging.lastSentAt') }}
                                    </dt>
                                    <dd class="mt-0.5 text-xs font-medium text-bridge-ink">
                                        <time
                                            v-if="status.lastSentAt"
                                            :datetime="status.lastSentAt"
                                        >{{ messageTimeFormat.format(new Date(status.lastSentAt)) }}</time>
                                        <template v-else>
                                            {{ t('bridge.messaging.noActivity') }}
                                        </template>
                                    </dd>
                                </div>
                            </dl>

                            <div class="flex flex-wrap items-center gap-2">
                                <Button
                                    v-if="status?.desiredState === 'enabled'"
                                    :size="36"
                                    variant="outlined"
                                    class="border-destructive/25 bg-destructive/8 text-destructive hover:bg-destructive/15"
                                    :disabled="busy"
                                    @click="action('stop')"
                                >
                                    <Icon name="askx-actions:stop" />
                                    {{ t('bridge.stop') }}
                                </Button>
                                <Button
                                    v-else
                                    :size="36"
                                    :disabled="busy"
                                    @click="action('start')"
                                >
                                    <Icon name="askx-actions:play" />
                                    {{ t('bridge.start') }}
                                </Button>

                                <Button
                                    :size="36"
                                    variant="outlined"
                                    class="border-bridge-ink/10 bg-card hover:border-bridge-accent dark:border-white/12"
                                    :disabled="busy"
                                    @click="action('restart')"
                                >
                                    <Icon name="askx-actions:refresh" />
                                    {{ t('bridge.restart') }}
                                </Button>

                                <Button
                                    :size="36"
                                    variant="outlined"
                                    class="border-bridge-ink/10 bg-card hover:border-bridge-accent sm:ml-auto dark:border-white/12"
                                    :disabled="busy"
                                    @click="action('update')"
                                >
                                    <Icon name="askx-actions:upload" />
                                    {{ t('bridge.applySavedConfig') }}
                                </Button>
                            </div>

                            <p
                                v-if="serviceLastError"
                                class="rounded-xl border border-destructive/25 bg-destructive/8 p-2.5 text-xs text-destructive"
                            >
                                <strong>{{ t('bridge.errorReason') }}</strong> {{ serviceLastError }}
                            </p>
                        </section>

                        <!-- 深色日志终端卡片 -->
                        <section class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[18px] border border-[#1d394b] bg-[#0f2533] text-slate-100 shadow-[0_12px_28px_-18px_rgba(15,37,51,0.75)]">
                            <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2.5">
                                <div class="flex items-center gap-2">
                                    <span class="text-xs font-semibold tracking-wide text-slate-100">
                                        {{ t('bridge.runtimeLogs') }}
                                    </span>
                                    <span class="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                                        {{ t('bridge.logsCount', { count: filteredLogs.length }) }}
                                    </span>
                                </div>

                                <div class="flex flex-wrap items-center gap-1.5">
                                    <button
                                        type="button"
                                        class="inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors"
                                        :class="autoFollow
                                            ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                                            : 'border-white/12 bg-white/5 text-slate-300 hover:bg-white/10'"
                                        @click="toggleAutoFollow"
                                    >
                                        <Icon
                                            name="askx-navigation:arrow-down"
                                            class="size-3"
                                        />
                                        {{ t('bridge.logsAutoFollow') }}
                                    </button>

                                    <button
                                        type="button"
                                        class="inline-flex h-7 items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10"
                                        @click="toggleLogLimit"
                                    >
                                        {{ logLimit === 40 ? t('bridge.logsShowMore') : t('bridge.logsShowRecent') }}
                                    </button>

                                    <button
                                        type="button"
                                        class="inline-flex h-7 items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-50"
                                        :disabled="logsLoading"
                                        @click="loadLogs"
                                    >
                                        <Icon
                                            :name="logsLoading ? 'askx-status:loading' : 'askx-actions:refresh'"
                                            class="size-3"
                                        />
                                        {{ t('bridge.refresh') }}
                                    </button>

                                    <button
                                        type="button"
                                        class="inline-flex h-7 items-center gap-1 rounded-lg border border-white/12 bg-white/5 px-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-40"
                                        :disabled="!filteredLogs.length"
                                        @click="copyLogs"
                                    >
                                        <Icon
                                            name="askx-actions:copy"
                                            class="size-3"
                                        />
                                        {{ t('bridge.logsCopy') }}
                                    </button>
                                </div>
                            </div>

                            <div class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-black/15 px-3.5 py-2">
                                <div class="flex items-center gap-1">
                                    <button
                                        v-for="option in logFilterOptions"
                                        :key="option.value"
                                        type="button"
                                        class="h-7 rounded-md border px-2 text-[11px] font-medium transition-colors"
                                        :class="logLevelFilter === option.value
                                            ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                                            : 'border-transparent bg-white/5 text-slate-300 hover:bg-white/10'"
                                        @click="logLevelFilter = option.value"
                                    >
                                        {{ option.label }}
                                    </button>
                                </div>

                                <div class="relative min-w-[160px] flex-1 sm:max-w-[220px]">
                                    <Icon
                                        name="askx-actions:search"
                                        class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
                                    />
                                    <input
                                        v-model="logKeyword"
                                        type="text"
                                        :aria-label="t('bridge.logsSearchPlaceholder')"
                                        :placeholder="t('bridge.logsSearchPlaceholder')"
                                        class="h-7 w-full rounded-lg border border-white/12 bg-black/25 pl-7 pr-2.5 text-xs text-slate-100 placeholder:text-slate-400 focus:border-emerald-400/50 focus:outline-none"
                                    >
                                </div>
                            </div>

                            <ScrollArea
                                ref="logsScrollRef"
                                class="min-h-0 flex-1 font-mono text-xs"
                                viewport-class="p-3"
                            >
                                <div
                                    v-if="filteredLogs.length"
                                    class="space-y-1.5"
                                >
                                    <div
                                        v-for="entry in filteredLogs"
                                        :key="entry.index"
                                        class="flex items-start gap-2 leading-relaxed"
                                    >
                                        <span
                                            v-if="entry.timestamp"
                                            class="shrink-0 select-none text-[11px] text-slate-400"
                                        >{{ entry.timestamp }}</span>
                                        <span
                                            v-if="entry.level !== 'plain'"
                                            class="mt-0.5 shrink-0 rounded border px-1.5 py-px text-[10px] font-semibold uppercase leading-tight"
                                            :class="getLogLevelClass(entry.level).badge"
                                        >{{ entry.level }}</span>
                                        <span
                                            class="min-w-0 flex-1 break-all"
                                            :class="getLogLevelClass(entry.level).text"
                                        >{{ entry.message }}</span>
                                    </div>
                                </div>
                                <p
                                    v-else
                                    class="py-8 text-center text-xs text-slate-400"
                                >
                                    {{ logs.length ? t('bridge.logsNoMatches') : t('bridge.noLogs') }}
                                </p>
                            </ScrollArea>
                        </section>
                    </div>

                    <!-- 分区 2：工作时间 -->
                    <ScrollArea
                        v-else-if="activeSection === 'worktime'"
                        class="min-h-0 flex-1"
                        viewport-class="h-full"
                    >
                        <div class="space-y-4 px-4 pb-5 pt-2 sm:px-6">
                            <div class="md:hidden">
                                <h3 class="text-sm font-bold text-bridge-ink">
                                    {{ t('bridge.workTime') }}
                                </h3>
                                <p class="mt-0.5 text-xs text-bridge-muted">
                                    {{ t('bridge.workTimeDescription') }}
                                </p>
                            </div>

                            <div
                                class="grid grid-cols-2 gap-1.5 rounded-2xl border border-bridge-ink/8 bg-[#eef8f9] p-1.5 dark:border-white/8 dark:bg-[#102030]"
                                role="radiogroup"
                                :aria-label="t('bridge.workTime')"
                            >
                                <button
                                    type="button"
                                    role="radio"
                                    :aria-checked="config.bridge.workTime.mode === 'always'"
                                    class="flex min-h-12 flex-col items-start justify-center rounded-xl px-3.5 py-2 text-left transition-all"
                                    :class="config.bridge.workTime.mode === 'always'
                                        ? 'bg-card text-bridge-ink shadow-[0_6px_16px_-10px_rgba(14,116,144,0.3)] ring-1 ring-bridge-ink/8 dark:ring-white/10'
                                        : 'text-bridge-muted hover:text-bridge-ink'"
                                    @click="config.bridge.workTime.mode = 'always'"
                                >
                                    <span class="text-sm font-semibold">{{ t('bridge.alwaysMode') }}</span>
                                    <span class="text-[11px] text-bridge-muted">{{ t('bridge.alwaysModeHint') }}</span>
                                </button>

                                <button
                                    type="button"
                                    role="radio"
                                    :aria-checked="config.bridge.workTime.mode === 'windows'"
                                    class="flex min-h-12 flex-col items-start justify-center rounded-xl px-3.5 py-2 text-left transition-all"
                                    :class="config.bridge.workTime.mode === 'windows'
                                        ? 'bg-card text-bridge-ink shadow-[0_6px_16px_-10px_rgba(14,116,144,0.3)] ring-1 ring-bridge-ink/8 dark:ring-white/10'
                                        : 'text-bridge-muted hover:text-bridge-ink'"
                                    @click="config.bridge.workTime.mode = 'windows'"
                                >
                                    <span class="text-sm font-semibold">{{ t('bridge.windowMode') }}</span>
                                    <span class="text-[11px] text-bridge-muted">{{ t('bridge.windowModeHint') }}</span>
                                </button>
                            </div>

                            <div
                                v-if="config.bridge.workTime.mode === 'windows'"
                                class="grid grid-cols-1 gap-3 rounded-[18px] border border-bridge-ink/8 bg-card p-4 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] sm:grid-cols-2 dark:border-white/8"
                            >
                                <label class="block space-y-1.5 text-sm">
                                    <span class="font-medium text-bridge-ink">{{ t('bridge.startTime') }}</span>
                                    <Input
                                        v-model="config.bridge.workTime.window.start"
                                        type="time"
                                        class="h-10 rounded-xl border-transparent bg-[#eef8f9] font-mono focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                    />
                                </label>
                                <label class="block space-y-1.5 text-sm">
                                    <span class="font-medium text-bridge-ink">{{ t('bridge.endTime') }}</span>
                                    <Input
                                        v-model="config.bridge.workTime.window.end"
                                        type="time"
                                        class="h-10 rounded-xl border-transparent bg-[#eef8f9] font-mono focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                    />
                                </label>
                            </div>

                            <p class="rounded-2xl bg-[#eef8f9]/90 px-4 py-3 text-xs leading-relaxed text-bridge-muted dark:bg-[#102030]/90">
                                {{ t('bridge.outsideWindowDescription') }}
                            </p>
                        </div>
                    </ScrollArea>

                    <!-- 分区 3：Codex 路径（V2 浅海盐输入凹槽 + 纯图标选择器始终同行） -->
                    <ScrollArea
                        v-else-if="activeSection === 'paths'"
                        class="min-h-0 flex-1"
                        viewport-class="h-full"
                    >
                        <div class="space-y-3 px-4 pb-5 pt-2 sm:px-6">
                            <div class="md:hidden">
                                <h3 class="text-sm font-bold text-bridge-ink">
                                    {{ t('bridge.tabCodexPaths') }}
                                </h3>
                                <p class="mt-0.5 text-xs text-bridge-muted">
                                    {{ t('bridge.pathsDescription') }}
                                </p>
                            </div>

                            <div
                                v-for="field in pathFields"
                                :key="field.key"
                                class="space-y-2 rounded-[18px] border border-bridge-ink/8 bg-card px-4 py-3.5 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] dark:border-white/8"
                            >
                                <div class="flex items-center justify-between gap-2">
                                    <label
                                        :for="`bridge-path-${field.key}`"
                                        class="text-[13px] font-semibold text-bridge-ink"
                                    >
                                        {{ field.label }}
                                    </label>
                                    <span class="rounded-full bg-[#eef8f9] px-2 py-0.5 text-[11px] font-semibold text-bridge-muted dark:bg-[#102030]">
                                        {{ field.badge }}
                                    </span>
                                </div>

                                <div class="flex items-center gap-2">
                                    <Input
                                        :id="`bridge-path-${field.key}`"
                                        v-model="config.bridge.paths[field.key]"
                                        :placeholder="field.placeholder"
                                        spellcheck="false"
                                        class="h-10 min-w-0 flex-1 rounded-xl border border-transparent bg-[#eef8f9] font-mono text-xs focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                    />
                                    <Button
                                        type="button"
                                        variant="outlined"
                                        :size="40"
                                        square
                                        class="size-10 shrink-0 rounded-xl border-bridge-ink/10 bg-card text-emerald-700 shadow-[0_4px_12px_-6px_rgba(16,185,129,0.32)] hover:border-bridge-accent hover:bg-bridge-accent-soft dark:border-white/12 dark:text-teal-300"
                                        :title="pickingField === field.key ? t('bridge.pickingPath') : field.buttonLabel"
                                        :aria-label="pickingField === field.key ? t('bridge.pickingPath') : `${field.buttonLabel}：${field.label}`"
                                        :disabled="busy || pickingField !== null"
                                        @click="choosePath(field.key, field.kind)"
                                    >
                                        <Icon
                                            :name="pickingField === field.key ? 'askx-status:loading' : field.icon"
                                            class="size-4"
                                        />
                                    </Button>
                                </div>

                                <p class="text-[11.5px] leading-relaxed text-bridge-muted">
                                    {{ field.hint }}
                                </p>
                            </div>
                        </div>
                    </ScrollArea>

                    <!-- 分区 4：飞书接入 -->
                    <ScrollArea
                        v-else
                        class="min-h-0 flex-1"
                        viewport-class="h-full"
                    >
                        <div class="space-y-4 px-4 pb-5 pt-2 sm:px-6">
                            <div class="md:hidden">
                                <h3 class="text-sm font-bold text-bridge-ink">
                                    {{ t('bridge.tabFeishu') }}
                                </h3>
                                <p class="mt-0.5 text-xs text-bridge-muted">
                                    {{ t('bridge.feishuDescription') }}
                                </p>
                            </div>

                            <div
                                class="grid grid-cols-2 gap-1.5 rounded-2xl border border-bridge-ink/8 bg-[#eef8f9] p-1.5 dark:border-white/8 dark:bg-[#102030]"
                                role="radiogroup"
                                :aria-label="t('bridge.source')"
                            >
                                <button
                                    type="button"
                                    role="radio"
                                    :aria-checked="config.bridge.feishu.source === 'openclaw'"
                                    class="h-10 rounded-xl px-3 text-sm font-semibold transition-all"
                                    :class="config.bridge.feishu.source === 'openclaw'
                                        ? 'bg-card text-bridge-ink shadow-[0_6px_16px_-10px_rgba(14,116,144,0.3)] ring-1 ring-bridge-ink/8 dark:ring-white/10'
                                        : 'text-bridge-muted hover:text-bridge-ink'"
                                    @click="config.bridge.feishu.source = 'openclaw'; secret = ''; connectionTestState = 'idle'"
                                >
                                    OpenClaw
                                </button>
                                <button
                                    type="button"
                                    role="radio"
                                    :aria-checked="config.bridge.feishu.source === 'custom'"
                                    class="h-10 rounded-xl px-3 text-sm font-semibold transition-all"
                                    :class="config.bridge.feishu.source === 'custom'
                                        ? 'bg-card text-bridge-ink shadow-[0_6px_16px_-10px_rgba(14,116,144,0.3)] ring-1 ring-bridge-ink/8 dark:ring-white/10'
                                        : 'text-bridge-muted hover:text-bridge-ink'"
                                    @click="config.bridge.feishu.source = 'custom'; secret = ''; connectionTestState = 'idle'"
                                >
                                    {{ t('bridge.custom') }}
                                </button>
                            </div>

                            <div
                                v-if="config.bridge.feishu.source === 'openclaw'"
                                class="space-y-3 rounded-[18px] border border-bridge-ink/8 bg-card p-4 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] dark:border-white/8"
                            >
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                    <span class="text-sm font-semibold text-bridge-ink">{{ t('bridge.currentAppId') }}</span>
                                    <Button
                                        type="button"
                                        variant="outlined"
                                        :size="36"
                                        class="border-bridge-ink/10 bg-card hover:border-bridge-accent dark:border-white/12"
                                        :disabled="busy"
                                        @click="detect"
                                    >
                                        <Icon name="askx-actions:search" />
                                        {{ t('bridge.detectApps') }}
                                    </Button>
                                </div>

                                <CsResponsiveSelect
                                    v-if="accounts.length"
                                    v-model="config.bridge.feishu.appId"
                                    title="App ID"
                                    placeholder="App ID"
                                    :close-label="t('common.close')"
                                    :clear-label="t('common.close')"
                                    :empty-text="t('bridge.noAccounts')"
                                    :options="accounts.map(account => ({ value: account.appId, label: `${account.name} · ${account.appId}` }))"
                                    @update:model-value="connectionTestState = 'idle'"
                                />
                                <div
                                    v-else
                                    class="rounded-xl bg-[#eef8f9] px-3.5 py-2.5 font-mono text-xs text-bridge-ink dark:bg-[#102030]"
                                >
                                    {{ config.bridge.feishu.appId || '—' }}
                                </div>
                            </div>

                            <div
                                v-else
                                class="space-y-3.5 rounded-[18px] border border-bridge-ink/8 bg-card p-4 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] dark:border-white/8"
                            >
                                <label class="block space-y-1.5 text-sm">
                                    <span class="font-semibold text-bridge-ink">App ID</span>
                                    <Input
                                        v-model="config.bridge.feishu.appId"
                                        class="h-10 rounded-xl border-transparent bg-[#eef8f9] font-mono text-xs focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                        spellcheck="false"
                                        @update:model-value="connectionTestState = 'idle'"
                                    />
                                </label>
                                <label class="block space-y-1.5 text-sm">
                                    <span class="font-semibold text-bridge-ink">App Secret</span>
                                    <Input
                                        v-model="secret"
                                        type="password"
                                        autocomplete="new-password"
                                        class="h-10 rounded-xl border-transparent bg-[#eef8f9] font-mono text-xs focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                        :placeholder="t('bridge.secretHint')"
                                        @update:model-value="connectionTestState = 'idle'"
                                    />
                                </label>
                            </div>

                            <div class="space-y-2 rounded-[18px] border border-bridge-ink/8 bg-card p-4 shadow-[0_8px_22px_-18px_rgba(14,116,144,0.28)] dark:border-white/8">
                                <label class="block space-y-1.5 text-sm">
                                    <span class="font-semibold text-bridge-ink">{{ t('bridge.adminOpenId') }}</span>
                                    <Input
                                        v-model="config.bridge.feishu.adminOpenId"
                                        class="h-10 rounded-xl border-transparent bg-[#eef8f9] font-mono text-xs focus-visible:border-bridge-accent focus-visible:bg-card dark:bg-[#102030]"
                                        :placeholder="t('bridge.adminOpenIdPlaceholder')"
                                        spellcheck="false"
                                    />
                                </label>
                                <p class="text-[11.5px] text-bridge-muted">
                                    {{ t('bridge.adminHint') }}
                                </p>
                            </div>

                            <div class="flex flex-wrap items-center gap-3">
                                <Button
                                    type="button"
                                    variant="outlined"
                                    :size="36"
                                    class="border-bridge-ink/10 bg-card hover:border-bridge-accent dark:border-white/12"
                                    :disabled="busy"
                                    @click="testConnection"
                                >
                                    <Icon name="askx-status:check" />
                                    {{ t('bridge.testConnection') }}
                                </Button>

                                <span
                                    v-if="connectionTestState === 'ok'"
                                    class="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-3 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                                >
                                    <Icon
                                        name="askx-status:check"
                                        class="size-3.5"
                                    />
                                    {{ t('bridge.connectionOk') }}
                                </span>
                                <span
                                    v-else-if="connectionTestState === 'error'"
                                    class="inline-flex items-center gap-1.5 rounded-full bg-destructive/12 px-3 py-1 text-xs font-medium text-destructive"
                                >
                                    <Icon
                                        name="askx-status:error"
                                        class="size-3.5"
                                    />
                                    {{ t('bridge.connectionFailed') }}
                                </span>
                            </div>
                        </div>
                    </ScrollArea>
                </template>

                <div
                    v-else
                    class="flex flex-1 items-center justify-center p-6 text-sm text-bridge-muted"
                >
                    {{ t('bridge.loading') }}
                </div>
            </div>
        </template>

        <template #footer="{ close }">
            <div class="flex w-full flex-wrap items-center justify-between gap-3">
                <template v-if="activeSection === 'server'">
                    <p class="text-xs text-bridge-muted">
                        {{ t('bridge.serviceFooterHint') }}
                    </p>
                    <Button
                        type="button"
                        variant="outlined"
                        :size="36"
                        class="ml-auto border-bridge-ink/10 bg-card hover:border-bridge-accent dark:border-white/12"
                        @click="close"
                    >
                        {{ t('common.close') }}
                    </Button>
                </template>
                <template v-else>
                    <span
                        class="inline-flex items-center gap-1.5 text-xs"
                        :class="canSaveCurrent ? 'font-medium text-amber-600 dark:text-amber-400' : 'text-bridge-muted'"
                    >
                        <span
                            v-if="canSaveCurrent"
                            class="size-2 rounded-full bg-amber-500"
                            aria-hidden="true"
                        />
                        {{ canSaveCurrent
                            ? t('bridge.unsavedChanges')
                            : (activeSection === 'worktime' ? t('bridge.scheduleSaveHint') : t('bridge.settingsDescription')) }}
                    </span>
                    <div class="ml-auto flex items-center gap-2">
                        <Button
                            v-if="canDiscardCurrent"
                            type="button"
                            variant="ghost"
                            :size="36"
                            :disabled="busy"
                            @click="discardChanges"
                        >
                            <Icon name="askx-actions:undo" />
                            {{ t('bridge.discardChanges') }}
                        </Button>
                        <Button
                            type="button"
                            :size="36"
                            :disabled="!canSaveCurrent"
                            @click="save"
                        >
                            {{ t('bridge.save') }}
                        </Button>
                    </div>
                </template>
            </div>
        </template>
    </CsResponsiveOverlayDialogDrawer>
</template>
