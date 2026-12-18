<script setup lang="ts">
import type Sortable from 'sortablejs'
import { useMediaQuery } from '@vueuse/core'
import { computed, nextTick, onMounted, onUnmounted, ref, watch, type DeepReadonly } from 'vue'
import BusBridgeCatalogTree from './BusBridgeCatalogTree.vue'
import BusBridgeNewSessionSelect from './BusBridgeNewSessionSelect.vue'
import BusBridgeAgent from './agent/BusBridgeAgent.vue'
import { provideAgentCore, useAgentCore } from './agent/core/useAgentCore'
import type { BridgeCatalogChange } from './BusBridgeItemMenu.vue'
import Button from '@/components/ui/button/Button.vue'
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/ui/drawer'
import Tooltip from '@/components/ui/tooltip/Tooltip.vue'
import TooltipTrigger from '@/components/ui/tooltip/TooltipTrigger.vue'
import TooltipContent from '@/components/ui/tooltip/TooltipContent.vue'
import { useBridgeSidebarGroupPreferences } from '@/composables/useBridgeSidebarGroupPreferences'
import { useBridgeProjectSettings } from '@/composables/useBridgeProjectSettings'
import { useBridgeServiceControl } from '@/composables/useBridgeServiceControl'
import { useBridgeCatalog, type BridgeCatalogProjectView, type BridgeCatalogThreadView } from '@/composables/useBridgeCatalog'

/** 服务状态与准入控制。 */
const { statusIndicator, requireRunning, openSettings } = useBridgeServiceControl()
/** 国际化文案与路由构建。 */
const { t } = useI18n()
const localePath = useLocalePath()
/** 桌面断点切换时同步关闭移动端抽屉，避免跨尺寸残留。 */
const isDesktop = useMediaQuery('(min-width: 1024px)')
const mobileDrawerOpen = ref(false)
watch(isDesktop, desktop => {
    if (desktop) mobileDrawerOpen.value = false
})
/** 群项目设置统一动态入口。 */
const { openProjectSettings } = useBridgeProjectSettings()
/** 统一目录与身份选择 owner。 */
const { sidebarGroups, catalogLoaded, catalogError, newSessionGroups, selectedChatId, selectedProjectPath, selectedThreadId, selectedProjectEntry, selectedThread, loadCatalog, selectThread: selectCatalogThread, selectNewThread, archiveThread, updateThreadTitle, acceptThread: acceptCatalogThread } = useBridgeCatalog()
/** 群组层的本地排序与展开偏好，不改变目录本身。 */
const { orderedGroups, isGroupOpen, setGroupOpen } = useBridgeSidebarGroupPreferences(sidebarGroups)
/** 一次性拦截拖拽合成点击；新的真实手势或键盘操作立即解除。 */
let suppressGroupClick = false
/** 仅群标题可发起排序，触屏保留短按展开与纵向滚动。 */
const groupDragOptions: Sortable.Options = {
    fallbackTolerance: 2,
    delay: 180,
    delayOnTouchOnly: true,
    touchStartThreshold: 4,
    onStart: () => { suppressGroupClick = true },
}
/** 新的真实按下手势开始时解除拖拽合成点击抑制。 */
function resetGroupClickGuard(): void {
    suppressGroupClick = false
}
/** 在 Reka 的点击处理前阻止拖拽附带点击。 */
function guardGroupClick(event: MouseEvent): void {
    if (!suppressGroupClick) return
    suppressGroupClick = false
    event.preventDefault()
    event.stopPropagation()
}
/** 标题的键盘排序与拖拽共用同一偏好提交入口。 */
function reorderGroup(event: KeyboardEvent, chatId: string): void {
    suppressGroupClick = false
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    /** 复制当前显示顺序，不修改目录 owner 的数组。 */
    const groups = [...orderedGroups.value]
    /** 当前群组与移动目标的位置。 */
    const index = groups.findIndex(group => group.chatId === chatId)
    /** 上下键只允许相邻群组交换。 */
    const target = index + (event.key === 'ArrowUp' ? -1 : 1)
    if (index < 0 || target < 0 || target >= groups.length) return
    groups.splice(target, 0, ...groups.splice(index, 1))
    orderedGroups.value = groups
}
/** 操作反馈。 */
const toast = useToast()
/** 显式新建重置草稿；选择群保留输入。 */
const draftSessionKey = ref(0)
/** 右侧聊天外壳的焦点入口。 */
const conversationPanel = ref<{ focus: () => void } | null>(null)
/** 会话页面生命周期。 */
let active = false
/** 导航选择意图序号，使较早的准入等待失效。 */
let navigationGeneration = 0
/** 历史项目与不可用项目只保留查看入口。 */
const readOnly = computed(() => Boolean(selectedProjectEntry.value && (!selectedProjectEntry.value.active || !selectedProjectEntry.value.available)))
/** 当前项目仍有效时才开放发送。 */
const canCompose = computed(() => Boolean(selectedProjectEntry.value?.active && selectedProjectEntry.value.available))
/** 服务状态的可访问说明。 */
const statusLabel = computed(() => t(statusIndicator.value.labelKey))
/** 移动端顶栏副标题展示当前群组与项目上下文。 */
const headerSubtitle = computed(() => {
    const groupName = sidebarGroups.value.find(group => group.chatId === selectedChatId.value)?.name
    const projectName = selectedProjectEntry.value?.project.name
    if (groupName && projectName) return `${groupName} · ${projectName}`
    return groupName || ''
})

/** 同步选择会话并使旧导航意图失效；历史项目保持只读。 */
function selectThread(group: { chatId: string }, entry: DeepReadonly<Pick<BridgeCatalogProjectView, 'project' | 'available' | 'active'>>, thread: DeepReadonly<BridgeCatalogThreadView>): void {
    navigationGeneration++
    if (!entry.available) { toast.error(t('bridge.projectUnavailableHint')); return }
    if (!active) return
    selectCatalogThread(group.chatId, entry.project.path, thread.id)
    mobileDrawerOpen.value = false
}

/** 等待输入栏装配后聚焦，过期导航不能抢焦点。 */
async function focusDraft(current: number): Promise<void> {
    await nextTick()
    if (active && current === navigationGeneration) conversationPanel.value?.focus()
}
/** 新建空会话或指定群会话，不在打开输入态时检查服务。 */
function createThread(chatId?: string): void {
    mobileDrawerOpen.value = false
    /** 用户本次明确的新建意图。 */
    const current = ++navigationGeneration
    if (!chatId) {
        selectNewThread()
        draftSessionKey.value++
        void focusDraft(current)
        return
    }
    ensureNewSessionGroup(chatId, current, true)
}

/** 统一打开指定群组的项目关联设置，移动端先收起侧栏抽屉。 */
function openGroupProjectSettings(chatId: string): void {
    mobileDrawerOpen.value = false
    openProjectSettings({ kind: 'group', chatId, onSaved: loadCatalog })
}

/** 移动端抽屉底部打开服务设置，先关闭目录抽屉再挂载设置层。 */
function openSettingsFromDrawer(): void {
    mobileDrawerOpen.value = false
    openSettings()
}
/** 选择群保留草稿，绑定完成前不改变现有导航。 */
function selectNewSessionGroup(chatId: string): void { ensureNewSessionGroup(chatId, ++navigationGeneration, false) }
/** 目录 owner 决定可用性，缺少有效项目时打开绑定入口。 */
function ensureNewSessionGroup(chatId: string, current: number, resetDraft: boolean): void {
    if (selectNewThread(chatId)) {
        if (resetDraft) draftSessionKey.value++
        void focusDraft(current)
        return
    }
    /** 绑定回调需要当前打开会话的有效句柄。 */
    const handle = openProjectSettings({ kind: 'group', chatId, onSaved: async () => {
        await loadCatalog()
        if (!active || current !== navigationGeneration || !handle.isOpen()) return
        if (!selectNewThread(chatId)) return
        if (resetDraft) draftSessionKey.value++
        handle.close()
        await focusDraft(current)
    } })
}

/** 项目/会话菜单操作完成后刷新唯一目录。 */
function catalogChanged(change: BridgeCatalogChange): void {
    if (change.action === 'rename-thread' && change.name !== undefined) updateThreadTitle(change.id, change.name)
    if (change.action === 'archive-thread' && archiveThread(change.id)) {
        navigationGeneration++
    }
    void loadCatalog()
}

/** Core 所需的稳定导航上下文。 */
const conversationContext = computed(() => ({ chatId: selectedChatId.value, projectPath: selectedProjectPath.value }))
/** 新会话提交到目录 owner 后退出输入态。 */
function acceptThread(thread: { id: string, title: string }): void {
    acceptCatalogThread(thread)
}
/** 消息、实时事件及发送生命周期统一交给会话 Core。 */
const agentCore = useAgentCore({ threadId: selectedThreadId, context: conversationContext, draftSessionKey, canCompose, requireRunning, onCreated: acceptThread, onCatalogChanged: () => { void loadCatalog() }, onTitle: updateThreadTitle })
/** 整个右侧 Agent 共用一个 Core，目录层只提供导航和目录回调。 */
provideAgentCore(agentCore)
/** 标题行内编辑复用既有目录写入 API 与授权链路。 */
async function renameConversation(name: string): Promise<boolean> {
    /** 名称更新绑定点击时的导航上下文。 */
    const current = navigationGeneration
    /** 待重命名的会话身份。 */
    const threadId = selectedThreadId.value
    /** 待重命名的项目身份。 */
    const projectPath = selectedProjectPath.value
    if (!threadId || !await requireRunning() || !active || current !== navigationGeneration) return false
    try {
        await $fetch('/api/bridge/catalog-action', { method: 'POST', body: { action: 'rename-thread', threadId, projectPath, name, confirmation: true }, retry: 0 })
        if (!active || current !== navigationGeneration) return false
        updateThreadTitle(threadId, name)
        return true
    }
    catch (cause) {
        if (active && current === navigationGeneration) toast.error((cause as { data?: { statusMessage?: string } }).data?.statusMessage || t('bridge.loadError'))
        return false
    }
}
onMounted(() => { active = true })
onUnmounted(() => { active = false; navigationGeneration++ })
</script>

<template>
    <div class="bridge-manager h-full min-h-0 min-w-0 overflow-hidden text-foreground">
        <section
            class="grid h-full min-h-0 min-w-0 grid-cols-1 lg:grid-cols-[clamp(17.5rem,21.5vw,20.5rem)_minmax(0,1fr)] lg:gap-3"
        >
            <aside
                class="hidden min-h-0 min-w-0 flex-col gap-3 lg:flex"
            >
                <header class="flex shrink-0 items-center gap-3 rounded-2xl border-[1.5px] border-bridge-border bg-bridge-surface px-4 py-3 supports-backdrop-filter:backdrop-blur-md lg:rounded-[26px] lg:shadow-[var(--ds-color-bridge-jelly-shadow)] [@media(prefers-reduced-transparency:reduce)]:bg-card!">
                    <div class="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-bridge-accent text-xs font-bold text-bridge-accent-fg">
                        AX
                    </div>
                    <div class="min-w-0">
                        <div class="flex items-center gap-1.5">
                            <p class="truncate text-base font-bold text-bridge-ink">
                                {{ t('common.bridgeNav') }}
                            </p>
                            <Tooltip>
                                <TooltipTrigger as-child>
                                    <span
                                        class="inline-flex size-4 shrink-0 items-center justify-center rounded-full"
                                        tabindex="0"
                                        role="status"
                                        :aria-label="statusLabel"
                                    ><span
                                        class="size-2 rounded-full"
                                        :class="statusIndicator.colorClass"
                                        aria-hidden="true"
                                    /></span>
                                </TooltipTrigger>
                                <TooltipContent>{{ statusLabel }}</TooltipContent>
                            </Tooltip>
                        </div>
                        <p class="truncate text-xs text-bridge-muted">
                            {{ t('bridge.managerEyebrow') }}
                        </p>
                    </div>
                    <Button
                        size="icon"
                        shape="pill"
                        class="bridge-mint-squishy ml-auto bg-bridge-accent text-bridge-accent-fg hover:bg-bridge-accent-hover"
                        :aria-label="t('bridge.newSession')"
                        @click="createThread()"
                    >
                        <Icon name="askx-actions:add" />
                    </Button>
                </header>
                <div class="flex min-h-0 flex-1 flex-col rounded-2xl border-[1.5px] border-bridge-border bg-bridge-surface supports-backdrop-filter:backdrop-blur-md lg:rounded-[26px] lg:shadow-[var(--ds-color-bridge-jelly-shadow)] [@media(prefers-reduced-transparency:reduce)]:bg-card! [@media(prefers-reduced-transparency:reduce)]:backdrop-filter-none!">
                    <BusBridgeCatalogTree
                        v-model:ordered-groups="orderedGroups"
                        :catalog-loaded="catalogLoaded"
                        :catalog-error="catalogError"
                        :sidebar-groups-length="sidebarGroups.length"
                        :selected-chat-id="selectedChatId"
                        :selected-project-path="selectedProjectPath"
                        :selected-thread-id="selectedThreadId"
                        :is-group-open="isGroupOpen"
                        :set-group-open="setGroupOpen"
                        :group-drag-options="groupDragOptions"
                        :guard-group-click="guardGroupClick"
                        :reset-group-click-guard="resetGroupClickGuard"
                        :reorder-group="reorderGroup"
                        @select-thread="selectThread"
                        @create-thread="createThread"
                        @open-project-settings="openGroupProjectSettings"
                        @catalog-changed="catalogChanged"
                    />
                </div>
            </aside>

            <Drawer
                v-model:open="mobileDrawerOpen"
                direction="left"
                :should-scale-background="false"
                :handle-only="true"
            >
                <DrawerContent class="bridge-mint-theme flex h-dvh max-h-dvh w-[min(85vw,20rem)] max-w-none flex-col overflow-hidden rounded-r-[26px] border-r-[1.5px] border-bridge-border bg-bridge-surface p-0 lg:hidden">
                    <DrawerTitle class="sr-only">
                        {{ t('common.bridgeNav') }}
                    </DrawerTitle>
                    <DrawerDescription class="sr-only">
                        {{ t('bridge.managerEyebrow') }}
                    </DrawerDescription>
                    <header class="flex shrink-0 items-center gap-3 border-b border-dashed border-bridge-border px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
                        <div class="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-bridge-accent text-xs font-bold text-bridge-accent-fg">
                            AX
                        </div>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2">
                                <p class="truncate text-base font-bold text-bridge-ink">
                                    {{ t('common.bridgeNav') }}
                                </p>
                                <span
                                    class="size-2 shrink-0 rounded-full"
                                    :class="statusIndicator.colorClass"
                                    aria-hidden="true"
                                />
                            </div>
                            <p class="truncate text-xs text-bridge-muted">
                                {{ statusLabel }}
                            </p>
                        </div>
                        <Button
                            variant="ghost"
                            size="icon"
                            class="rounded-full text-bridge-muted hover:bg-bridge-surface-subtle hover:text-bridge-ink"
                            :aria-label="t('common.closeNavigation')"
                            @click="mobileDrawerOpen = false"
                        >
                            <Icon name="askx-actions:close" />
                        </Button>
                    </header>

                    <BusBridgeCatalogTree
                        v-model:ordered-groups="orderedGroups"
                        :catalog-loaded="catalogLoaded"
                        :catalog-error="catalogError"
                        :sidebar-groups-length="sidebarGroups.length"
                        :selected-chat-id="selectedChatId"
                        :selected-project-path="selectedProjectPath"
                        :selected-thread-id="selectedThreadId"
                        :is-group-open="isGroupOpen"
                        :set-group-open="setGroupOpen"
                        :group-drag-options="groupDragOptions"
                        :guard-group-click="guardGroupClick"
                        :reset-group-click-guard="resetGroupClickGuard"
                        :reorder-group="reorderGroup"
                        @select-thread="selectThread"
                        @create-thread="createThread"
                        @open-project-settings="openGroupProjectSettings"
                        @catalog-changed="catalogChanged"
                    />

                    <nav
                        class="grid shrink-0 grid-cols-4 gap-1 border-t border-dashed border-bridge-border bg-bridge-surface-subtle/85 p-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
                        :aria-label="t('common.bridgeNav')"
                    >
                        <Button
                            as-child
                            variant="ghost"
                            class="h-auto min-w-0 flex-col gap-1 rounded-2xl px-1 py-1.5 text-[11px] font-medium text-bridge-muted hover:bg-bridge-surface/70 hover:text-bridge-ink"
                        >
                            <NuxtLink
                                :to="localePath('/')"
                                @click="mobileDrawerOpen = false"
                            >
                                <Icon
                                    name="askx-navigation:home-alt"
                                    class="size-4 shrink-0"
                                />
                                <span class="max-w-full truncate">{{ t('layout.homeTitle') }}</span>
                            </NuxtLink>
                        </Button>
                        <Button
                            variant="ghost"
                            class="h-auto min-w-0 flex-col gap-1 rounded-2xl bg-bridge-surface px-1 py-1.5 text-[11px] font-bold text-bridge-accent shadow-xs"
                            aria-current="page"
                            @click="mobileDrawerOpen = false"
                        >
                            <Icon
                                name="askx-objects:chat"
                                class="size-4 shrink-0"
                            />
                            <span class="max-w-full truncate">{{ t('bridge.sessionsNav') }}</span>
                        </Button>
                        <Button
                            as-child
                            variant="ghost"
                            class="h-auto min-w-0 flex-col gap-1 rounded-2xl px-1 py-1.5 text-[11px] font-medium text-bridge-muted hover:bg-bridge-surface/70 hover:text-bridge-ink"
                        >
                            <NuxtLink
                                :to="localePath('/bridge/management')"
                                @click="mobileDrawerOpen = false"
                            >
                                <Icon
                                    name="askx-objects:project-management"
                                    class="size-4 shrink-0"
                                />
                                <span class="max-w-full truncate">{{ t('bridge.managementNav') }}</span>
                            </NuxtLink>
                        </Button>
                        <Button
                            variant="ghost"
                            class="h-auto min-w-0 flex-col gap-1 rounded-2xl px-1 py-1.5 text-[11px] font-medium text-bridge-muted hover:bg-bridge-surface/70 hover:text-bridge-ink"
                            @click="openSettingsFromDrawer"
                        >
                            <Icon
                                name="askx-actions:settings"
                                class="size-4 shrink-0"
                            />
                            <span class="max-w-full truncate">{{ t('bridge.settingsNav') }}</span>
                        </Button>
                    </nav>
                </DrawerContent>
            </Drawer>

            <BusBridgeAgent
                ref="conversationPanel"
                :title="selectedThread?.title || t('bridge.newSession')"
                :subtitle="headerSubtitle"
                :read-only="readOnly"
                :rename="renameConversation"
            >
                <template #header-leading>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        class="relative shrink-0 rounded-2xl border border-bridge-border bg-bridge-surface-subtle/80 text-bridge-ink lg:hidden"
                        :aria-label="t('layout.openNavigation')"
                        @click="mobileDrawerOpen = true"
                    >
                        <Icon
                            name="askx-navigation:menu"
                            class="size-5"
                        />
                        <span
                            class="absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-bridge-surface"
                            :class="statusIndicator.colorClass"
                            aria-hidden="true"
                        />
                    </Button>
                </template>
                <template #header-trailing>
                    <Button
                        type="button"
                        size="icon"
                        shape="pill"
                        class="bridge-mint-squishy shrink-0 bg-bridge-accent text-bridge-accent-fg hover:bg-bridge-accent-hover lg:hidden"
                        :aria-label="t('bridge.newSession')"
                        @click="createThread()"
                    >
                        <Icon name="askx-actions:add" />
                    </Button>
                </template>
                <template
                    v-if="!selectedThreadId"
                    #composer-context
                >
                    <BusBridgeNewSessionSelect
                        :groups="newSessionGroups"
                        :selected-chat-id="selectedChatId"
                        @select="selectNewSessionGroup"
                    />
                </template>
            </BusBridgeAgent>
        </section>
    </div>
</template>
