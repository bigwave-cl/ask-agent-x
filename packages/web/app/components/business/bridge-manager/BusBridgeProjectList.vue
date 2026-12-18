<script setup lang="ts">
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import Switch from '@/components/ui/switch/Switch.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Tooltip from '@/components/ui/tooltip/Tooltip.vue'
import TooltipTrigger from '@/components/ui/tooltip/TooltipTrigger.vue'
import TooltipContent from '@/components/ui/tooltip/TooltipContent.vue'
import BusBridgeItemMenu from './BusBridgeItemMenu.vue'
import type { BridgeCatalogChange } from './BusBridgeItemMenu.vue'
import { formatMiddleTruncatedPath, type BridgeProjectSummary } from './bridgeRelationView'

/** 项目列表消费的目录记录。 */
interface Project {
    /** 目录身份。 */
    path: string
    /** 显示名称。 */
    name: string
    /** 目录是否可用，省略时默认可用。 */
    available?: boolean
    /** Codex 项目最近更新时间。 */
    updatedAt?: string | null
}

/** 项目列表由调用方提供目录及关联状态。 */
const props = withDefaults(defineProps<{
    /** 全部登记项目。 */
    projects: Project[]
    /** 展示群组关联操作（用于 /bridge 内单群绑定弹窗）。 */
    relationMode?: boolean
    /** 右侧检视面板模式：点击行选中查看关联群组，不在表格上叠放浮层。 */
    inspectorMode?: boolean
    /** 项目跨群关联汇总（仅项目管理模式展示）。 */
    projectSummaries?: ReadonlyMap<string, BridgeProjectSummary>
    /** 当前检视选中的项目路径。 */
    selectedProjectPath?: string
    /** 已绑定的目录身份。 */
    linkedPaths?: string[]
    /** 当前激活目录。 */
    activePath?: string
    /** 正在提交关联的目录。 */
    pendingPaths?: string[]
}>(), {
    relationMode: false,
    inspectorMode: false,
    projectSummaries: undefined,
    selectedProjectPath: '',
    linkedPaths: () => [],
    activePath: '',
    pendingPaths: () => [],
})

/** 上层负责编辑器及关联事务。 */
const emit = defineEmits<{
    import: []
    edit: [project: Project]
    select: [project: Project]
    changed: [change: BridgeCatalogChange]
    toggle: [project: Project]
    'activation-change': [project: Project, active: boolean]
}>()

/** 翻译入口。 */
const { t, locale } = useI18n()
/** 仅用于当前列表的搜索草稿。 */
const search = ref('')
/** 当前列表的更新时间排序方向，默认最近更新优先。 */
const sortDirection = ref<'asc' | 'desc'>('desc')

/** 将 ISO 时间转换为列表中的短日期时间。 */
function formatUpdatedAt(value?: string | null): string {
    if (!value) return t('bridge.neverUpdated')
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp)) return t('bridge.neverUpdated')
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}

/** 切换更新时间的升降序。 */
function toggleSort(): void {
    sortDirection.value = sortDirection.value === 'desc' ? 'asc' : 'desc'
}

/** 读取单项目的跨群关联摘要。 */
function summaryFor(path: string): BridgeProjectSummary | undefined {
    return props.projectSummaries?.get(path)
}

/** 按名称和完整路径筛选；relationMode 下固定按「当前激活 → 历史关联 → 未绑定」置顶。 */
const filteredProjects = computed(() => {
    /** 忽略大小写的搜索文本。 */
    const query = search.value.trim().toLocaleLowerCase()
    return props.projects
        .filter(project => `${project.name}\n${project.path}`.toLocaleLowerCase().includes(query))
        .sort((left, right) => {
            if (props.relationMode) {
                const leftRank = props.activePath === left.path ? 0 : props.linkedPaths.includes(left.path) ? 1 : 2
                const rightRank = props.activePath === right.path ? 0 : props.linkedPaths.includes(right.path) ? 1 : 2
                if (leftRank !== rightRank) return leftRank - rightRank
            }
            /** 无记录或非法日期始终排在有效时间之后。 */
            const leftTime = left.updatedAt ? Date.parse(left.updatedAt) : Number.NaN
            /** 右侧记录的有效时间戳。 */
            const rightTime = right.updatedAt ? Date.parse(right.updatedAt) : Number.NaN
            if (!Number.isFinite(leftTime)) return Number.isFinite(rightTime) ? 1 : 0
            if (!Number.isFinite(rightTime)) return -1
            return sortDirection.value === 'desc' ? rightTime - leftTime : leftTime - rightTime
        })
})
</script>

<template>
    <div
        class="flex min-h-0 min-w-0 flex-1 flex-col"
        :class="relationMode ? 'gap-5' : 'gap-4'"
    >
        <div class="flex shrink-0 flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
            <div
                class="relative min-w-0 flex-1 sm:min-w-40"
                :class="{ 'sm:max-w-sm': !relationMode }"
            >
                <Icon
                    name="askx-actions:search"
                    class="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                    v-model="search"
                    :placeholder="t('bridge.searchProjects')"
                    :aria-label="t('bridge.searchProjects')"
                    class="h-10 rounded-full border-bridge-border pl-9 text-bridge-ink"
                    :class="relationMode ? 'bg-card' : 'bg-card/85 dark:bg-card/85'"
                />
            </div>
            <div class="flex items-center gap-2 sm:ml-auto">
                <Button
                    type="button"
                    variant="outlined"
                    :size="40"
                    shape="pill"
                    class="bridge-mint-squishy shrink-0 border-bridge-border bg-card px-3.5 text-xs text-bridge-ink hover:bg-bridge-surface-subtle sm:hidden"
                    :aria-label="t(sortDirection === 'asc' ? 'bridge.updatedSortAscending' : 'bridge.updatedSortDescending')"
                    @click="toggleSort"
                >
                    <Icon
                        name="askx-navigation:arrow-up"
                        :class="{ 'rotate-180': sortDirection === 'desc' }"
                        class="size-3.5"
                        aria-hidden="true"
                    />
                    {{ t('bridge.updatedAt') }}
                </Button>
                <Button
                    :variant="relationMode ? 'outlined' : 'primary'"
                    :size="40"
                    shape="pill"
                    class="bridge-mint-squishy min-w-0 flex-1 sm:w-auto sm:flex-none"
                    @click="emit('import')"
                >
                    <Icon name="askx-actions:add" />{{ t('bridge.importProject') }}
                </Button>
            </div>
        </div>
        <ScrollArea
            class="min-h-0 flex-1"
            viewport-class="p-1 [&>div]:!block [&>div]:!w-full [&>div]:!min-w-0 sm:[&>div]:!w-auto sm:[&>div]:!min-w-full"
            orientation="both"
        >
            <!-- 移动端无横向滚动卡片列表 -->
            <div class="min-w-0 space-y-2.5 sm:hidden">
                <div
                    v-if="!filteredProjects.length"
                    class="flex flex-col items-center gap-2.5 rounded-[22px] border border-dashed border-bridge-border-soft bg-card/70 px-4 py-8 text-center text-sm text-bridge-muted"
                >
                    <span>{{ search.trim() ? t('bridge.noSearchResults') : t('bridge.noProjects') }}</span>
                    <Button
                        v-if="search.trim()"
                        type="button"
                        variant="outlined"
                        size="sm"
                        shape="pill"
                        @click="search = ''"
                    >
                        {{ t('bridge.clearSearch') }}
                    </Button>
                </div>
                <article
                    v-for="project in filteredProjects"
                    :key="project.path"
                    class="min-w-0 space-y-2.5 overflow-hidden rounded-[22px] border-[1.5px] bg-card p-3.5 shadow-[var(--ds-color-bridge-jelly-shadow)]"
                    :class="inspectorMode && selectedProjectPath === project.path ? 'border-bridge-accent bg-bridge-surface-subtle/50' : 'border-bridge-border-soft'"
                >
                    <div class="flex items-start gap-3">
                        <div
                            class="flex size-9 shrink-0 items-center justify-center rounded-2xl"
                            :class="(relationMode && activePath === project.path) || (!relationMode && (summaryFor(project.path)?.activeCount ?? 0) > 0)
                                ? 'bg-bridge-accent text-bridge-accent-fg'
                                : 'bg-bridge-accent-soft text-bridge-accent'"
                        >
                            <Icon
                                :name="relationMode && activePath === project.path ? 'askx-objects:folder-open' : 'askx-objects:folder'"
                                class="size-4"
                            />
                        </div>
                        <div class="min-w-0 flex-1 space-y-1">
                            <div class="flex min-w-0 flex-wrap items-center gap-2">
                                <button
                                    v-if="inspectorMode && !relationMode"
                                    type="button"
                                    class="min-w-0 truncate text-left text-sm font-semibold text-bridge-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    :aria-label="`${t('bridge.projectBindingsTitle')} · ${project.name}`"
                                    @click="emit('select', project)"
                                >
                                    {{ project.name }}
                                </button>
                                <span
                                    v-else
                                    class="truncate text-sm font-semibold"
                                >{{ project.name }}</span>
                                <span
                                    v-if="project.available === false"
                                    class="inline-flex shrink-0 items-center gap-1 text-xs text-destructive"
                                >
                                    <Icon
                                        name="askx-status:error"
                                        class="size-3.5"
                                    />{{ t('bridge.projectUnavailable') }}
                                </span>
                            </div>
                            <p
                                class="truncate font-mono text-xs text-muted-foreground"
                                :title="project.path"
                            >
                                {{ formatMiddleTruncatedPath(project.path) }}
                            </p>
                        </div>
                        <Button
                            v-if="inspectorMode && !relationMode"
                            type="button"
                            variant="outlined"
                            :size="40"
                            shape="pill"
                            class="bridge-mint-squishy h-10 shrink-0 border-bridge-border bg-bridge-surface-subtle/80 px-3.5 text-bridge-ink hover:bg-bridge-accent-soft"
                            :aria-hidden="true"
                            tabindex="-1"
                            @click="emit('select', project)"
                        >
                            <Icon
                                name="askx-actions:settings"
                                class="size-4"
                            />{{ t('bridge.settingsNav') }}
                        </Button>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                        <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                            <template v-if="!relationMode && projectSummaries">
                                <span
                                    v-if="summaryFor(project.path)?.activeCount"
                                    class="inline-flex items-center gap-1.5 rounded-full bg-bridge-accent-soft px-2.5 py-0.5 font-medium text-bridge-accent"
                                >
                                    <span class="size-1.5 rounded-full bg-current" />
                                    {{ t('bridge.activeGroupsCount', { count: summaryFor(project.path)!.activeCount }) }}
                                </span>
                                <span
                                    v-if="summaryFor(project.path)?.historyCount"
                                    class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted"
                                >{{ t('bridge.historyGroupsCount', { count: summaryFor(project.path)!.historyCount }) }}</span>
                                <span
                                    v-if="!summaryFor(project.path)?.totalRefs"
                                    class="text-bridge-muted"
                                >{{ t('bridge.noLinkedGroups') }}</span>
                            </template>
                            <span class="text-xs text-muted-foreground">{{ formatUpdatedAt(project.updatedAt) }}</span>
                        </div>
                        <div
                            v-if="relationMode"
                            class="flex items-center gap-2.5"
                        >
                            <Switch
                                v-if="linkedPaths.includes(project.path)"
                                class="aria-[checked=false]:bg-bridge-switch-off"
                                :model-value="activePath === project.path"
                                :disabled="pendingPaths.includes(project.path) || (project.available === false && activePath !== project.path)"
                                :aria-busy="pendingPaths.includes(project.path)"
                                :aria-label="`${t(activePath === project.path ? 'bridge.deactivateProject' : 'bridge.activateProject')} · ${project.name}`"
                                @update:model-value="emit('activation-change', project, $event)"
                            />
                            <Button
                                :variant="linkedPaths.includes(project.path) ? 'ghost' : 'tertiary'"
                                :size="36"
                                :class="linkedPaths.includes(project.path) ? 'text-muted-foreground hover:text-destructive' : ''"
                                :disabled="pendingPaths.includes(project.path) || (project.available === false && !linkedPaths.includes(project.path))"
                                :aria-label="`${t(linkedPaths.includes(project.path) ? 'bridge.unlinkProject' : 'bridge.linkProject')} · ${project.name}`"
                                @click="emit('toggle', project)"
                            >
                                <Icon
                                    :name="pendingPaths.includes(project.path) ? 'askx-status:loading' : linkedPaths.includes(project.path) ? 'askx-actions:unlink' : 'askx-actions:link'"
                                    :class="{ 'animate-spin': pendingPaths.includes(project.path) }"
                                />
                                <span>{{ t(linkedPaths.includes(project.path) ? 'bridge.unlinkProject' : 'bridge.linkProject') }}</span>
                            </Button>
                        </div>
                        <slot
                            v-else-if="!inspectorMode"
                            name="operations"
                            :project="project"
                        >
                            <BusBridgeItemMenu
                                kind="project"
                                :item-id="project.path"
                                :label="project.name"
                                :disabled="project.available === false"
                                @settings="emit('edit', project)"
                                @changed="emit('changed', $event)"
                            />
                        </slot>
                    </div>
                </article>
            </div>

            <!-- 桌面端表格 -->
            <div
                class="hidden sm:block"
                :class="relationMode ? 'min-w-[540px] overflow-hidden' : 'min-w-[32rem]'"
            >
                <table class="w-full table-fixed">
                    <thead class="text-xs text-muted-foreground">
                        <tr>
                            <th
                                scope="col"
                                class="py-3 text-left font-medium"
                                :class="relationMode ? 'px-4' : 'w-[38%] px-3'"
                            >
                                {{ t('bridge.projectInfo') }}
                            </th>
                            <th
                                v-if="!relationMode && projectSummaries"
                                scope="col"
                                class="w-[30%] px-3 py-3 text-left font-medium"
                            >
                                {{ t('bridge.linkedGroupsColumn') }}
                            </th>
                            <th
                                scope="col"
                                class="py-3 text-left font-medium"
                                :class="relationMode ? 'w-36 px-4' : 'w-40 px-3'"
                                :aria-sort="sortDirection === 'asc' ? 'ascending' : 'descending'"
                            >
                                <button
                                    type="button"
                                    class="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    :aria-label="t(sortDirection === 'asc' ? 'bridge.updatedSortAscending' : 'bridge.updatedSortDescending')"
                                    @click="toggleSort"
                                >
                                    {{ t('bridge.updatedAt') }}
                                    <Icon
                                        name="askx-navigation:arrow-up"
                                        :class="{ 'rotate-180': sortDirection === 'desc' }"
                                        class="size-3.5"
                                        aria-hidden="true"
                                    />
                                </button>
                            </th>
                            <th
                                scope="col"
                                class="py-3"
                                :class="relationMode ? 'w-28 px-4' : 'w-14 px-3'"
                            />
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-if="!filteredProjects.length">
                            <td
                                :colspan="!relationMode && projectSummaries ? 4 : 3"
                                class="px-3 py-10 text-center"
                            >
                                <div class="flex flex-col items-center gap-2.5 text-sm text-bridge-muted">
                                    <span>{{ search.trim() ? t('bridge.noSearchResults') : t('bridge.noProjects') }}</span>
                                    <Button
                                        v-if="search.trim()"
                                        type="button"
                                        variant="outlined"
                                        size="sm"
                                        shape="pill"
                                        @click="search = ''"
                                    >
                                        {{ t('bridge.clearSearch') }}
                                    </Button>
                                </div>
                            </td>
                        </tr>
                        <tr
                            v-for="project in filteredProjects"
                            :key="project.path"
                            class="border-b border-bridge-border-soft transition-colors last:border-0 hover:bg-bridge-surface-subtle/50"
                            :class="[
                                inspectorMode && !relationMode ? 'cursor-pointer' : '',
                                inspectorMode && !relationMode && selectedProjectPath === project.path ? 'bg-bridge-surface-subtle/80' : '',
                            ]"
                            @click="inspectorMode && !relationMode ? emit('select', project) : undefined"
                        >
                            <td :class="relationMode ? 'px-4 py-3.5' : 'p-3'">
                                <div
                                    class="flex min-w-0 items-center"
                                    :class="relationMode ? 'gap-3.5' : 'gap-3'"
                                >
                                    <div
                                        class="flex shrink-0 items-center justify-center rounded-2xl"
                                        :class="[
                                            relationMode ? 'size-10' : 'size-9',
                                            (relationMode && activePath === project.path) || (!relationMode && (summaryFor(project.path)?.activeCount ?? 0) > 0)
                                                ? 'bg-bridge-accent text-bridge-accent-fg'
                                                : 'bg-bridge-accent-soft text-bridge-accent',
                                        ]"
                                    >
                                        <Icon
                                            :name="relationMode && activePath === project.path ? 'askx-objects:folder-open' : 'askx-objects:folder'"
                                            :class="relationMode ? 'size-5' : 'size-4'"
                                        />
                                    </div>
                                    <div class="min-w-0 flex-1 space-y-1">
                                        <div class="flex min-w-0 items-center gap-2">
                                            <button
                                                v-if="inspectorMode && !relationMode"
                                                type="button"
                                                class="truncate text-left text-sm font-semibold text-bridge-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                :aria-label="`${t('bridge.projectBindingsTitle')} · ${project.name}`"
                                                @click.stop="emit('select', project)"
                                            >
                                                {{ project.name }}
                                            </button>
                                            <span
                                                v-else
                                                class="truncate text-sm"
                                                :class="relationMode ? 'font-semibold' : 'font-medium'"
                                            >{{ project.name }}</span>
                                            <Tooltip v-if="project.available === false">
                                                <TooltipTrigger as-child>
                                                    <span
                                                        tabindex="0"
                                                        class="inline-flex shrink-0 items-center gap-1 text-xs text-destructive"
                                                        :aria-label="t('bridge.projectUnavailableHint')"
                                                    >
                                                        <Icon
                                                            name="askx-status:error"
                                                            class="size-3.5"
                                                        />{{ t('bridge.projectUnavailable') }}
                                                    </span>
                                                </TooltipTrigger>
                                                <TooltipContent class="max-w-64">
                                                    {{ t('bridge.projectUnavailableHint') }}
                                                </TooltipContent>
                                            </Tooltip>
                                        </div>
                                        <p
                                            class="truncate font-mono text-xs text-muted-foreground"
                                            :title="project.path"
                                        >
                                            {{ formatMiddleTruncatedPath(project.path) }}
                                        </p>
                                    </div>
                                </div>
                            </td>
                            <td
                                v-if="!relationMode && projectSummaries"
                                class="px-3 py-3"
                            >
                                <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                    <span
                                        v-if="summaryFor(project.path)?.activeCount"
                                        class="inline-flex items-center gap-1.5 rounded-full bg-bridge-accent-soft px-2.5 py-0.5 font-medium text-bridge-accent"
                                    >
                                        <span class="size-1.5 rounded-full bg-current" />
                                        {{ t('bridge.activeGroupsCount', { count: summaryFor(project.path)!.activeCount }) }}
                                    </span>
                                    <span
                                        v-if="summaryFor(project.path)?.historyCount"
                                        class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted"
                                    >{{ t('bridge.historyGroupsCount', { count: summaryFor(project.path)!.historyCount }) }}</span>
                                    <span
                                        v-if="!summaryFor(project.path)?.totalRefs"
                                        class="text-bridge-muted"
                                    >{{ t('bridge.noLinkedGroups') }}</span>
                                </div>
                            </td>
                            <td
                                class="whitespace-nowrap text-xs text-muted-foreground"
                                :class="relationMode ? 'px-4 py-3.5' : 'p-3'"
                            >
                                {{ formatUpdatedAt(project.updatedAt) }}
                            </td>
                            <td
                                class="text-right"
                                :class="relationMode ? 'px-4 py-3.5' : 'p-3'"
                            >
                                <div
                                    v-if="relationMode"
                                    class="flex items-center justify-end gap-2 whitespace-nowrap"
                                >
                                    <Tooltip v-if="linkedPaths.includes(project.path)">
                                        <TooltipTrigger
                                            v-if="pendingPaths.includes(project.path) || (project.available === false && activePath !== project.path)"
                                            as-child
                                        >
                                            <span
                                                class="inline-flex min-h-9 items-center"
                                                tabindex="0"
                                            >
                                                <Switch
                                                    class="aria-[checked=false]:bg-bridge-switch-off"
                                                    :model-value="activePath === project.path"
                                                    disabled
                                                    :aria-busy="pendingPaths.includes(project.path)"
                                                    :aria-label="`${t(activePath === project.path ? 'bridge.deactivateProject' : 'bridge.activateProject')} · ${project.name}`"
                                                    @update:model-value="emit('activation-change', project, $event)"
                                                />
                                            </span>
                                        </TooltipTrigger>
                                        <TooltipTrigger
                                            v-else
                                            as-child
                                        >
                                            <Switch
                                                class="aria-[checked=false]:bg-bridge-switch-off"
                                                :model-value="activePath === project.path"
                                                :aria-busy="pendingPaths.includes(project.path)"
                                                :aria-label="`${t(activePath === project.path ? 'bridge.deactivateProject' : 'bridge.activateProject')} · ${project.name}`"
                                                @update:model-value="emit('activation-change', project, $event)"
                                            />
                                        </TooltipTrigger>
                                        <TooltipContent>{{ t(activePath === project.path ? 'bridge.currentProject' : 'bridge.activateProject') }}</TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button
                                                :variant="linkedPaths.includes(project.path) ? 'ghost' : 'tertiary'"
                                                :size="36"
                                                square
                                                :class="linkedPaths.includes(project.path) ? 'text-muted-foreground hover:text-destructive' : ''"
                                                :disabled="pendingPaths.includes(project.path) || (project.available === false && !linkedPaths.includes(project.path))"
                                                :aria-label="`${t(linkedPaths.includes(project.path) ? 'bridge.unlinkProject' : 'bridge.linkProject')} · ${project.name}`"
                                                @click="emit('toggle', project)"
                                            >
                                                <Icon
                                                    :name="pendingPaths.includes(project.path) ? 'askx-status:loading' : linkedPaths.includes(project.path) ? 'askx-actions:unlink' : 'askx-actions:link'"
                                                    :class="{ 'animate-spin': pendingPaths.includes(project.path) }"
                                                />
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ t(linkedPaths.includes(project.path) ? 'bridge.unlinkProject' : 'bridge.linkProject') }}</TooltipContent>
                                    </Tooltip>
                                </div>
                                <span
                                    v-else-if="inspectorMode"
                                    class="inline-flex size-8 items-center justify-center rounded-full text-bridge-muted"
                                    aria-hidden="true"
                                >
                                    <Icon
                                        name="askx-actions:settings"
                                        class="size-4"
                                    />
                                </span>
                                <slot
                                    v-else
                                    name="operations"
                                    :project="project"
                                >
                                    <BusBridgeItemMenu
                                        kind="project"
                                        :item-id="project.path"
                                        :label="project.name"
                                        :disabled="project.available === false"
                                        @settings="emit('edit', project)"
                                        @changed="emit('changed', $event)"
                                    />
                                </slot>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </ScrollArea>
    </div>
</template>
