<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useResponsiveOverlayViewport } from '@/components/common/responsive-overlay/useResponsiveOverlayViewport'
import Button from '@/components/ui/button/Button.vue'
import Drawer from '@/components/ui/drawer/Drawer.vue'
import DrawerContent from '@/components/ui/drawer/DrawerContent.vue'
import DrawerDescription from '@/components/ui/drawer/DrawerDescription.vue'
import DrawerTitle from '@/components/ui/drawer/DrawerTitle.vue'
import Input from '@/components/ui/input/Input.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Switch from '@/components/ui/switch/Switch.vue'
import Tooltip from '@/components/ui/tooltip/Tooltip.vue'
import TooltipContent from '@/components/ui/tooltip/TooltipContent.vue'
import TooltipTrigger from '@/components/ui/tooltip/TooltipTrigger.vue'
import { useCopyText } from '@/composables/useCopyText'
import {
    buildGroupProjectSections,
    buildProjectGroupSections,
    formatMiddleTruncatedPath,
    type BridgeRelationProject,
    type BridgeRelationRegistry,
} from './bridgeRelationView'

/** 抽屉当前聚焦的群组或项目。 */
export type BridgeRelationInspectorTarget
    = | { /** 按群组管理绑定关系。 */ kind: 'group', /** 目标群 ID。 */ chatId: string }
      | { /** 按项目反查跨群激活与历史记录。 */ kind: 'project', /** 目标项目路径。 */ projectPath: string }

/** 抽屉开关由上层关系页控制，支持关闭退场动画期间保留目标内容。 */
const open = defineModel<boolean>('open', { default: false })

/** 抽屉检视参数，只消费上游快照。 */
const props = withDefaults(defineProps<{
    /** 当前检视对象。 */
    target: BridgeRelationInspectorTarget | null
    /** 服务端关系快照。 */
    registry: BridgeRelationRegistry | null
    /** 合并不可达历史项后的可选项目目录。 */
    projects: readonly BridgeRelationProject[]
    /** 正在提交中的 `(chatId::projectPath)` 键集合。 */
    pendingKeys?: readonly string[]
    /** 是否正在执行移除项目操作。 */
    removing?: boolean
}>(), { pendingKeys: () => [], removing: false })

/** 全部变更与弹窗动作统一交回关系页 owner 串行处理。 */
const emit = defineEmits<{
    close: []
    import: []
    rename: [project: BridgeRelationProject]
    'remove-project': [project: BridgeRelationProject]
    link: [chatId: string, project: BridgeRelationProject]
    unlink: [chatId: string, project: BridgeRelationProject]
    'activation-change': [chatId: string, project: BridgeRelationProject, active: boolean]
    'clear-project-history': [project: BridgeRelationProject]
}>()

/** 国际化与复制反馈。 */
const { t } = useI18n()
const toast = useToast()
/** 桌面端从右侧滑出，移动端从底部滑出，与项目统一抽屉手势保持一致。 */
const { isDesktop } = useResponsiveOverlayViewport('(min-width: 768px)')
const drawerDirection = computed(() => isDesktop.value ? 'right' : 'bottom')
/** 群视角项目搜索草稿。 */
const projectSearch = ref('')

/** 切换不同群或项目时清空局部搜索词。 */
watch(() => props.target ? (props.target.kind === 'group' ? `g:${props.target.chatId}` : `p:${props.target.projectPath}`) : '', () => {
    projectSearch.value = ''
})

/** 当前检视的群组信息。 */
const activeGroup = computed(() => {
    if (props.target?.kind !== 'group') return null
    const { chatId } = props.target
    return props.registry?.groups.find(group => group.chatId === chatId) ?? {
        chatId,
        name: chatId,
        updatedAt: null,
    }
})

/** 当前检视的项目信息。 */
const activeProject = computed<BridgeRelationProject | null>(() => {
    if (props.target?.kind !== 'project') return null
    const path = props.target.projectPath
    return props.projects.find(project => project.path === path) ?? {
        path,
        name: path.split('/').pop() || path,
        available: false,
        updatedAt: null,
    }
})

/** 单群视角拆分后的「已关联（激活置顶）」与「未关联」项目。 */
const groupSections = computed(() => {
    if (props.target?.kind !== 'group') return { linked: [], unbound: [] }
    return buildGroupProjectSections(props.registry, props.projects, props.target.chatId, projectSearch.value)
})

/** 项目视角拆分后的「激活群」与「历史群」。 */
const projectSections = computed(() => {
    if (props.target?.kind !== 'project') return { active: [], history: [], totalRefs: 0 }
    return buildProjectGroupSections(props.registry, props.target.projectPath)
})

/** 抽屉无障碍标题。 */
const drawerTitleText = computed(() => {
    if (!props.target) return t('bridge.managementTitle')
    return t(props.target.kind === 'group' ? 'bridge.groupBindingsTitle' : 'bridge.projectBindingsTitle')
})

/** 抽屉无障碍描述。 */
const drawerDescriptionText = computed(() => {
    if (props.target?.kind === 'group') return activeGroup.value?.name || ''
    if (props.target?.kind === 'project') return activeProject.value?.name || ''
    return ''
})

/** 构造与父级队列一致的并发锁键。 */
function pendingKey(chatId: string, projectPath: string): string {
    return `${chatId}::${projectPath}`
}

/** 查询指定 `(群, 项目)` 是否正在提交写入。 */
function isPending(chatId: string, projectPath: string): boolean {
    return props.pendingKeys.includes(pendingKey(chatId, projectPath))
}

/** 构造以项目路径作为兜底的群关联对象（处理失效或未登记路径）。 */
function resolveProjectForPair(projectPath: string): BridgeRelationProject {
    return props.projects.find(project => project.path === projectPath) ?? {
        path: projectPath,
        name: projectPath.split('/').pop() || projectPath,
        available: false,
        updatedAt: null,
    }
}

/** 复制项目完整路径并提示结果。 */
async function copyProjectPath(event: MouseEvent, path: string): Promise<void> {
    const copied = await useCopyText({
        el: (event.currentTarget as HTMLElement | null) ?? undefined,
        text: path,
    })
    if (copied) toast.success(t('bridge.pathCopied'))
    else toast.error(t('bridge.conversation.messageCopyFailed'))
}

/** 关闭抽屉并通知父级。 */
function closeDrawer(): void {
    open.value = false
    emit('close')
}
</script>

<template>
    <Drawer
        v-model:open="open"
        :direction="drawerDirection"
        :should-scale-background="false"
        :handle-only="true"
    >
        <DrawerContent
            class="bridge-mint-theme flex flex-col overflow-hidden border-bridge-border bg-card p-0 text-bridge-ink shadow-2xl data-[vaul-drawer-direction=right]:h-dvh data-[vaul-drawer-direction=right]:max-h-dvh data-[vaul-drawer-direction=right]:w-[min(440px,calc(100vw-2rem))] data-[vaul-drawer-direction=right]:max-w-none data-[vaul-drawer-direction=right]:rounded-l-[26px] data-[vaul-drawer-direction=right]:border-l-[1.5px] data-[vaul-drawer-direction=right]:sm:max-w-[440px] data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:h-[88dvh] data-[vaul-drawer-direction=bottom]:max-h-[88dvh] data-[vaul-drawer-direction=bottom]:rounded-t-[26px] data-[vaul-drawer-direction=bottom]:border-t-[1.5px]"
        >
            <DrawerTitle class="sr-only">
                {{ drawerTitleText }}
            </DrawerTitle>
            <DrawerDescription class="sr-only">
                {{ drawerDescriptionText }}
            </DrawerDescription>

            <template v-if="target">
                <!-- 抽屉头部 -->
                <header class="flex shrink-0 items-start justify-between gap-3 border-b border-bridge-border-soft px-5 pb-3.5 pt-4">
                    <div class="min-w-0 flex-1 space-y-1">
                        <p class="text-xs font-semibold text-bridge-accent">
                            {{ t(target.kind === 'group' ? 'bridge.groupBindingsTitle' : 'bridge.projectBindingsTitle') }}
                        </p>
                        <div class="flex min-w-0 items-center gap-2">
                            <h2 class="truncate text-base font-bold text-bridge-ink">
                                {{ target.kind === 'group' ? activeGroup?.name : activeProject?.name }}
                            </h2>
                            <span
                                v-if="target.kind === 'project' && activeProject?.available === false"
                                class="inline-flex shrink-0 items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
                            >
                                <Icon
                                    name="askx-status:error"
                                    class="size-3"
                                />{{ t('bridge.projectUnavailable') }}
                            </span>
                        </div>
                        <p
                            v-if="target.kind === 'group' && activeGroup"
                            class="truncate font-mono text-xs text-bridge-muted"
                            :title="activeGroup.chatId"
                        >
                            {{ activeGroup.chatId }}
                        </p>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        shape="pill"
                        class="shrink-0 text-bridge-muted hover:bg-bridge-surface-subtle hover:text-bridge-ink"
                        :aria-label="t('common.close')"
                        @click="closeDrawer"
                    >
                        <Icon
                            name="askx-actions:close"
                            class="size-4"
                        />
                    </Button>
                </header>

                <!-- 群组视角主体 -->
                <template v-if="target.kind === 'group' && activeGroup">
                    <div class="shrink-0 space-y-3 border-b border-dashed border-bridge-border-soft px-5 py-3.5">
                        <p class="text-xs leading-5 text-bridge-muted">
                            {{ t('bridge.currentProjectHint') }}
                        </p>
                        <div class="flex items-center gap-2">
                            <div class="relative min-w-0 flex-1">
                                <Icon
                                    name="askx-actions:search"
                                    class="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-bridge-muted"
                                />
                                <Input
                                    v-model="projectSearch"
                                    :placeholder="t('bridge.searchProjects')"
                                    :aria-label="t('bridge.searchProjects')"
                                    class="h-9 rounded-full border-bridge-border bg-card pl-9 text-xs text-bridge-ink"
                                />
                            </div>
                            <Button
                                type="button"
                                variant="outlined"
                                :size="36"
                                shape="pill"
                                class="bridge-mint-squishy shrink-0 border-bridge-border bg-card text-xs text-bridge-ink hover:bg-bridge-surface-subtle"
                                @click="emit('import')"
                            >
                                <Icon
                                    name="askx-actions:add"
                                    class="size-3.5"
                                />{{ t('bridge.importProject') }}
                            </Button>
                        </div>
                    </div>

                    <ScrollArea
                        class="min-h-0 flex-1"
                        viewport-class="px-5 py-4 [&>div]:!block [&>div]:!w-full [&>div]:!min-w-0"
                    >
                        <div class="space-y-5">
                            <!-- 已关联项目（激活置顶） -->
                            <section class="space-y-2.5">
                                <div class="flex items-center justify-between text-xs font-medium text-bridge-muted">
                                    <span>{{ t('bridge.linkedProjectsSection') }}（{{ groupSections.linked.length }}）</span>
                                </div>
                                <div
                                    v-if="!groupSections.linked.length"
                                    class="rounded-2xl border border-dashed border-bridge-border-soft bg-bridge-surface-subtle/50 px-3.5 py-3 text-xs text-bridge-muted"
                                >
                                    {{ projectSearch.trim() ? t('bridge.noSearchResults') : t('bridge.noActiveProject') }}
                                </div>
                                <div
                                    v-for="item in groupSections.linked"
                                    :key="item.project.path"
                                    class="flex items-center gap-3 rounded-2xl border p-3 transition-colors"
                                    :class="item.active ? 'border-bridge-accent bg-bridge-surface-subtle/75' : 'border-bridge-border-soft bg-card'"
                                >
                                    <div
                                        class="flex size-9 shrink-0 items-center justify-center rounded-xl"
                                        :class="item.active ? 'bg-bridge-accent text-bridge-accent-fg' : 'bg-bridge-accent-soft text-bridge-accent'"
                                    >
                                        <Icon
                                            :name="item.active ? 'askx-objects:folder-open' : 'askx-objects:folder'"
                                            class="size-4"
                                        />
                                    </div>
                                    <div class="min-w-0 flex-1 space-y-0.5">
                                        <div class="flex min-w-0 items-center gap-1.5">
                                            <span
                                                class="truncate text-sm font-semibold text-bridge-ink"
                                                :title="item.project.name"
                                            >{{ item.project.name }}</span>
                                            <span
                                                v-if="item.project.available === false"
                                                class="inline-flex shrink-0 items-center gap-1 text-[11px] text-destructive"
                                            >
                                                <Icon
                                                    name="askx-status:error"
                                                    class="size-3"
                                                />{{ t('bridge.projectUnavailable') }}
                                            </span>
                                        </div>
                                        <p
                                            class="truncate font-mono text-[11.5px] text-bridge-muted"
                                            :title="item.project.path"
                                        >
                                            {{ formatMiddleTruncatedPath(item.project.path) }}
                                            <span v-if="item.sessions"> · {{ t('bridge.sessionsCount', { count: item.sessions }) }}</span>
                                        </p>
                                    </div>
                                    <div class="flex shrink-0 items-center gap-1.5">
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <span class="inline-flex items-center">
                                                    <Switch
                                                        class="aria-[checked=false]:bg-bridge-switch-off"
                                                        :model-value="item.active"
                                                        :disabled="isPending(activeGroup.chatId, item.project.path) || (item.project.available === false && !item.active)"
                                                        :aria-busy="isPending(activeGroup.chatId, item.project.path)"
                                                        :aria-label="`${t(item.active ? 'bridge.deactivateProject' : 'bridge.activateProject')} · ${item.project.name}`"
                                                        @update:model-value="emit('activation-change', activeGroup.chatId, item.project, $event)"
                                                    />
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t(item.active ? 'bridge.deactivateProject' : 'bridge.activateProject') }}</TooltipContent>
                                        </Tooltip>
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    shape="pill"
                                                    class="text-bridge-muted hover:bg-destructive/10 hover:text-destructive"
                                                    :disabled="isPending(activeGroup.chatId, item.project.path)"
                                                    :aria-label="`${t('bridge.unlinkProject')} · ${item.project.name}`"
                                                    @click="emit('unlink', activeGroup.chatId, item.project)"
                                                >
                                                    <Icon
                                                        :name="isPending(activeGroup.chatId, item.project.path) ? 'askx-status:loading' : 'askx-actions:unlink'"
                                                        class="size-4"
                                                        :class="{ 'animate-spin': isPending(activeGroup.chatId, item.project.path) }"
                                                    />
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t('bridge.unlinkProject') }}</TooltipContent>
                                        </Tooltip>
                                    </div>
                                </div>
                            </section>

                            <!-- 未关联项目 -->
                            <section
                                v-if="groupSections.unbound.length"
                                class="space-y-2.5"
                            >
                                <div class="text-xs font-medium text-bridge-muted">
                                    {{ t('bridge.unlinkedProjectsSection') }}（{{ groupSections.unbound.length }}）
                                </div>
                                <div
                                    v-for="item in groupSections.unbound"
                                    :key="item.project.path"
                                    class="flex items-center gap-3 rounded-2xl border border-bridge-border-soft bg-card p-3 transition-colors hover:border-bridge-border"
                                >
                                    <div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-bridge-surface-subtle text-bridge-muted">
                                        <Icon
                                            name="askx-objects:folder"
                                            class="size-4"
                                        />
                                    </div>
                                    <div class="min-w-0 flex-1 space-y-0.5">
                                        <div class="flex min-w-0 items-center gap-1.5">
                                            <span
                                                class="truncate text-sm font-medium text-bridge-ink"
                                                :title="item.project.name"
                                            >{{ item.project.name }}</span>
                                            <span
                                                v-if="item.project.available === false"
                                                class="inline-flex shrink-0 items-center gap-1 text-[11px] text-destructive"
                                            >
                                                <Icon
                                                    name="askx-status:error"
                                                    class="size-3"
                                                />{{ t('bridge.projectUnavailable') }}
                                            </span>
                                        </div>
                                        <p
                                            class="truncate font-mono text-[11.5px] text-bridge-muted"
                                            :title="item.project.path"
                                        >
                                            {{ formatMiddleTruncatedPath(item.project.path) }}
                                        </p>
                                    </div>
                                    <Button
                                        type="button"
                                        variant="outlined"
                                        :size="36"
                                        shape="pill"
                                        class="bridge-mint-squishy shrink-0 border-bridge-border bg-card text-xs text-bridge-ink hover:bg-bridge-accent-soft hover:text-bridge-accent"
                                        :disabled="isPending(activeGroup.chatId, item.project.path) || item.project.available === false"
                                        :aria-label="`${t('bridge.linkProject')} · ${item.project.name}`"
                                        @click="emit('link', activeGroup.chatId, item.project)"
                                    >
                                        <Icon
                                            :name="isPending(activeGroup.chatId, item.project.path) ? 'askx-status:loading' : 'askx-actions:link'"
                                            class="size-3.5"
                                            :class="{ 'animate-spin': isPending(activeGroup.chatId, item.project.path) }"
                                        />{{ t('bridge.bindProjectShort') }}
                                    </Button>
                                </div>
                            </section>

                            <!-- 搜索无结果重置 -->
                            <div
                                v-if="projectSearch.trim() && !groupSections.linked.length && !groupSections.unbound.length"
                                class="flex flex-col items-center gap-2 py-4 text-center text-xs text-bridge-muted"
                            >
                                <span>{{ t('bridge.noSearchResults') }}</span>
                                <Button
                                    type="button"
                                    variant="outlined"
                                    size="sm"
                                    shape="pill"
                                    @click="projectSearch = ''"
                                >
                                    {{ t('bridge.clearSearch') }}
                                </Button>
                            </div>
                        </div>
                    </ScrollArea>
                </template>

                <!-- 项目视角主体 -->
                <template v-else-if="target.kind === 'project' && activeProject">
                    <ScrollArea
                        class="min-h-0 flex-1"
                        viewport-class="px-5 py-4 [&>div]:!block [&>div]:!w-full [&>div]:!min-w-0"
                    >
                        <div class="space-y-5">
                            <!-- 完整路径信息块 -->
                            <div class="rounded-2xl border border-bridge-border-soft bg-bridge-surface-subtle/60 p-3.5">
                                <div class="mb-1.5 flex items-center justify-between gap-2">
                                    <span class="text-xs font-medium text-bridge-muted">{{ t('bridge.projectPath') }}</span>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        shape="pill"
                                        class="h-7 px-2.5 text-xs text-bridge-muted hover:bg-card hover:text-bridge-ink"
                                        @click="copyProjectPath($event, activeProject.path)"
                                    >
                                        <Icon
                                            name="askx-actions:copy"
                                            class="size-3.5"
                                        />{{ t('bridge.copyPath') }}
                                    </Button>
                                </div>
                                <p class="break-all font-mono text-xs leading-5 text-bridge-ink">
                                    {{ activeProject.path }}
                                </p>
                            </div>

                            <!-- 正在激活此项目的群组 -->
                            <section
                                v-if="projectSections.active.length"
                                class="space-y-2.5"
                            >
                                <div class="text-xs font-medium text-bridge-muted">
                                    {{ t('bridge.activeGroupsSection') }}（{{ projectSections.active.length }}）
                                </div>
                                <div
                                    v-for="item in projectSections.active"
                                    :key="item.group.chatId"
                                    class="flex items-center gap-3 rounded-2xl border border-bridge-accent bg-bridge-surface-subtle/75 p-3"
                                >
                                    <div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-bridge-accent text-bridge-accent-fg">
                                        <Icon
                                            name="askx-objects:users"
                                            class="size-4"
                                        />
                                    </div>
                                    <div class="min-w-0 flex-1 space-y-0.5">
                                        <div class="truncate text-sm font-semibold text-bridge-ink">
                                            {{ item.group.name }}
                                        </div>
                                        <p class="truncate font-mono text-[11.5px] text-bridge-muted">
                                            {{ item.group.chatId }} · {{ t('bridge.sessionsCount', { count: item.sessions }) }}
                                        </p>
                                    </div>
                                    <div class="flex shrink-0 items-center gap-1.5">
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <span class="inline-flex items-center">
                                                    <Switch
                                                        class="aria-[checked=false]:bg-bridge-switch-off"
                                                        :model-value="true"
                                                        :disabled="isPending(item.group.chatId, activeProject.path)"
                                                        :aria-busy="isPending(item.group.chatId, activeProject.path)"
                                                        :aria-label="`${t('bridge.deactivateProject')} · ${item.group.name}`"
                                                        @update:model-value="emit('activation-change', item.group.chatId, resolveProjectForPair(activeProject.path), $event)"
                                                    />
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t('bridge.deactivateProject') }}</TooltipContent>
                                        </Tooltip>
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    shape="pill"
                                                    class="text-bridge-muted hover:bg-destructive/10 hover:text-destructive"
                                                    :disabled="isPending(item.group.chatId, activeProject.path)"
                                                    :aria-label="`${t('bridge.unlinkProject')} · ${item.group.name}`"
                                                    @click="emit('unlink', item.group.chatId, resolveProjectForPair(activeProject.path))"
                                                >
                                                    <Icon
                                                        :name="isPending(item.group.chatId, activeProject.path) ? 'askx-status:loading' : 'askx-actions:unlink'"
                                                        class="size-4"
                                                        :class="{ 'animate-spin': isPending(item.group.chatId, activeProject.path) }"
                                                    />
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t('bridge.unlinkProject') }}</TooltipContent>
                                        </Tooltip>
                                    </div>
                                </div>
                            </section>

                            <!-- 历史绑定留痕的群组 -->
                            <section
                                v-if="projectSections.history.length"
                                class="space-y-2.5"
                            >
                                <div class="flex items-center justify-between gap-2">
                                    <span class="text-xs font-medium text-bridge-muted">
                                        {{ t('bridge.historyGroupsSection') }}（{{ projectSections.history.length }}）
                                    </span>
                                    <Button
                                        type="button"
                                        variant="outlined"
                                        size="sm"
                                        shape="pill"
                                        class="h-7 border-bridge-border bg-card px-2.5 text-xs text-bridge-ink hover:bg-bridge-accent-soft hover:text-bridge-accent"
                                        @click="emit('clear-project-history', activeProject)"
                                    >
                                        {{ t('bridge.clearAllHistory') }}
                                    </Button>
                                </div>
                                <div
                                    v-for="item in projectSections.history"
                                    :key="item.group.chatId"
                                    class="flex items-center gap-3 rounded-2xl border border-bridge-border-soft bg-card p-3"
                                >
                                    <div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-bridge-accent-soft text-bridge-accent">
                                        <Icon
                                            name="askx-objects:users"
                                            class="size-4"
                                        />
                                    </div>
                                    <div class="min-w-0 flex-1 space-y-0.5">
                                        <div class="truncate text-sm font-medium text-bridge-ink">
                                            {{ item.group.name }}
                                        </div>
                                        <p class="truncate font-mono text-[11.5px] text-bridge-muted">
                                            {{ item.group.chatId }} · {{ t('bridge.sessionsCount', { count: item.sessions }) }}
                                        </p>
                                    </div>
                                    <div class="flex shrink-0 items-center gap-1.5">
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <span class="inline-flex items-center">
                                                    <Switch
                                                        class="aria-[checked=false]:bg-bridge-switch-off"
                                                        :model-value="false"
                                                        :disabled="isPending(item.group.chatId, activeProject.path) || activeProject.available === false"
                                                        :aria-busy="isPending(item.group.chatId, activeProject.path)"
                                                        :aria-label="`${t('bridge.activateProject')} · ${item.group.name}`"
                                                        @update:model-value="emit('activation-change', item.group.chatId, resolveProjectForPair(activeProject.path), $event)"
                                                    />
                                                </span>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t('bridge.activateProject') }}</TooltipContent>
                                        </Tooltip>
                                        <Tooltip>
                                            <TooltipTrigger as-child>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    shape="pill"
                                                    class="text-bridge-muted hover:bg-destructive/10 hover:text-destructive"
                                                    :disabled="isPending(item.group.chatId, activeProject.path)"
                                                    :aria-label="`${t('bridge.unlinkProject')} · ${item.group.name}`"
                                                    @click="emit('unlink', item.group.chatId, resolveProjectForPair(activeProject.path))"
                                                >
                                                    <Icon
                                                        :name="isPending(item.group.chatId, activeProject.path) ? 'askx-status:loading' : 'askx-actions:unlink'"
                                                        class="size-4"
                                                        :class="{ 'animate-spin': isPending(item.group.chatId, activeProject.path) }"
                                                    />
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>{{ t('bridge.unlinkProject') }}</TooltipContent>
                                        </Tooltip>
                                    </div>
                                </div>
                            </section>

                            <!-- 无关联提示 -->
                            <div
                                v-if="!projectSections.totalRefs"
                                class="rounded-2xl border border-dashed border-bridge-border-soft bg-bridge-surface-subtle/50 px-3.5 py-3 text-xs leading-5 text-bridge-muted"
                            >
                                {{ t('bridge.projectNoBindingsHint') }}
                            </div>
                        </div>
                    </ScrollArea>

                    <!-- 项目底栏操作 -->
                    <footer class="flex shrink-0 items-center justify-between gap-2 border-t border-bridge-border-soft px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
                        <Button
                            type="button"
                            variant="outlined"
                            :size="36"
                            shape="pill"
                            class="bridge-mint-squishy border-bridge-border bg-card text-bridge-ink hover:bg-bridge-surface-subtle"
                            :disabled="activeProject.available === false || removing"
                            @click="emit('rename', activeProject)"
                        >
                            <Icon
                                name="askx-actions:edit"
                                class="size-4"
                            />{{ t('bridge.rename') }}
                        </Button>
                        <Button
                            type="button"
                            variant="outlined"
                            :size="36"
                            shape="pill"
                            :class="projectSections.totalRefs === 0 && activeProject.available !== false
                                ? 'border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/15'
                                : 'border-bridge-border-soft text-bridge-muted'"
                            :disabled="projectSections.totalRefs > 0 || activeProject.available === false || removing"
                            :title="projectSections.totalRefs > 0 ? t('bridge.unlinkBeforeRemove') : t('bridge.removeProject')"
                            @click="emit('remove-project', activeProject)"
                        >
                            <Icon
                                :name="removing ? 'askx-status:loading' : 'askx-actions:delete'"
                                class="size-4"
                                :class="{ 'animate-spin': removing }"
                            />
                            {{ projectSections.totalRefs > 0
                                ? t('bridge.removeProjectBlocked', { count: projectSections.totalRefs })
                                : t('bridge.removeProject') }}
                        </Button>
                    </footer>
                </template>
            </template>
        </DrawerContent>
    </Drawer>
</template>
