<script setup lang="ts">
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Tabs from '@/components/ui/tabs/Tabs.vue'
import TabsList from '@/components/ui/tabs/TabsList.vue'
import TabsTrigger from '@/components/ui/tabs/TabsTrigger.vue'
import type { BridgeGroupSummary } from './bridgeRelationView'

/** 只读群列表与页级分类。 */
const props = defineProps<{
    /** 当前路由展示的管理分类。 */
    mode: 'groups' | 'projects'
    /** 是否展示分类入口。 */
    showModeTabs: boolean
    /** 可搜索排序的群组记录。 */
    groups: { chatId: string, name: string, updatedAt?: string | null }[]
    /** 各群组当前激活与历史项目绑定摘要。 */
    groupSummaries?: ReadonlyMap<string, BridgeGroupSummary>
    /** 当前在右侧检视面板中选中的群组 ID。 */
    selectedChatId?: string
    /** 是否正在与服务同步。 */
    syncing: boolean
}>()

/** 所有关系行为交回唯一 owner。 */
const emit = defineEmits<{ 'update:mode': [value: 'groups' | 'projects'], settings: [chatId: string], sync: [] }>()
/** 翻译入口。 */
const { t, locale } = useI18n()
/** 群名称搜索。 */
const search = ref('')
/** 当前列表的更新时间排序方向，默认最近更新优先。 */
const sortDirection = ref<'asc' | 'desc'>('desc')

/** 切换更新时间的升降序。 */
function toggleSort(): void {
    sortDirection.value = sortDirection.value === 'desc' ? 'asc' : 'desc'
}

/** 读取单群的绑定摘要，缺省返回空占位。 */
function summaryFor(chatId: string): BridgeGroupSummary | undefined {
    return props.groupSummaries?.get(chatId)
}

/** 页面显示的群组按管理资料最近更新时间排序。 */
const groups = computed(() => {
    const query = search.value.trim().toLocaleLowerCase()
    return [...props.groups]
        .filter(group => {
            if (!query) return true
            const summary = summaryFor(group.chatId)
            const activeText = summary?.activeProject ? `${summary.activeProject.name} ${summary.activeProject.path}` : ''
            return `${group.name} ${group.chatId} ${activeText}`.toLocaleLowerCase().includes(query)
        })
        .sort((left, right) => {
            /** 无记录或非法日期始终排在有效时间之后。 */
            const leftTime = left.updatedAt ? Date.parse(left.updatedAt) : Number.NaN
            /** 右侧记录的有效时间戳。 */
            const rightTime = right.updatedAt ? Date.parse(right.updatedAt) : Number.NaN
            if (!Number.isFinite(leftTime)) return Number.isFinite(rightTime) ? 1 : 0
            if (!Number.isFinite(rightTime)) return -1
            return sortDirection.value === 'desc' ? rightTime - leftTime : leftTime - rightTime
        })
})

/** 将 ISO 时间转换为当前语言环境的短日期时间。 */
function formatUpdatedAt(value?: string | null): string {
    if (!value) return t('bridge.neverUpdated')
    /** 可供当前语言环境格式化的更新时间。 */
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp)) return t('bridge.neverUpdated')
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}
</script>

<template>
    <div class="mx-auto flex min-h-0 w-full min-w-0 max-w-7xl flex-1 flex-col gap-4 px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:gap-7 sm:px-6 sm:pb-7 lg:px-8">
        <Tabs
            v-if="showModeTabs"
            :model-value="mode"
            class="shrink-0"
            @update:model-value="emit('update:mode', $event as 'groups' | 'projects')"
        >
            <TabsList
                variant="segment"
                shape="regular"
                size="36"
                class="grid w-full grid-cols-2 sm:inline-flex sm:w-auto"
                :aria-label="t('bridge.managementTabs')"
            >
                <TabsTrigger value="groups">
                    {{ t('bridge.groupManagement') }}
                </TabsTrigger>
                <TabsTrigger value="projects">
                    {{ t('bridge.projectManagement') }}
                </TabsTrigger>
            </TabsList>
        </Tabs>
        <div
            v-if="mode === 'groups'"
            class="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
        >
            <div class="flex shrink-0 flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                <div class="relative min-w-0 flex-1 sm:min-w-40 sm:max-w-sm">
                    <Icon
                        name="askx-actions:search"
                        class="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                        v-model="search"
                        :placeholder="t('bridge.searchGroups')"
                        :aria-label="t('bridge.searchGroups')"
                        class="h-10 rounded-full border-bridge-border bg-card/85 pl-9 text-bridge-ink dark:bg-card/85"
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
                        variant="outlined"
                        :size="40"
                        shape="pill"
                        class="bridge-mint-squishy min-w-0 flex-1 border-bridge-border bg-card text-bridge-ink hover:bg-bridge-surface-subtle sm:w-auto sm:flex-none"
                        :disabled="syncing"
                        @click="emit('sync')"
                    >
                        <Icon
                            :name="syncing ? 'askx-status:loading' : 'askx-actions:refresh'"
                            :class="{ 'animate-spin': syncing }"
                        />
                        {{ t(syncing ? 'bridge.refreshingGroups' : 'bridge.syncGroups') }}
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
                        v-if="!groups.length"
                        class="flex flex-col items-center gap-2.5 rounded-[22px] border border-dashed border-bridge-border-soft bg-card/70 px-4 py-8 text-center text-sm text-bridge-muted"
                    >
                        <span>{{ search.trim() ? t('bridge.noSearchResults') : t('bridge.noGroups') }}</span>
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
                        v-for="group in groups"
                        :key="group.chatId"
                        class="min-w-0 overflow-hidden rounded-[22px] border-[1.5px] bg-card p-3.5 shadow-[var(--ds-color-bridge-jelly-shadow)]"
                        :class="selectedChatId === group.chatId ? 'border-bridge-accent bg-bridge-surface-subtle/50' : 'border-bridge-border-soft'"
                    >
                        <div class="flex items-start justify-between gap-3">
                            <button
                                type="button"
                                class="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                :aria-label="`${t('bridge.groupBindingsTitle')} · ${group.name}`"
                                @click="emit('settings', group.chatId)"
                            >
                                <span
                                    class="flex size-9 shrink-0 items-center justify-center rounded-2xl"
                                    :class="summaryFor(group.chatId)?.activeProject ? 'bg-bridge-accent text-bridge-accent-fg' : 'bg-bridge-accent-soft text-bridge-accent'"
                                >
                                    <Icon
                                        name="askx-objects:users"
                                        class="size-4"
                                    />
                                </span>
                                <span class="min-w-0 flex-1 space-y-0.5">
                                    <span class="block truncate text-sm font-semibold text-bridge-ink">{{ group.name }}</span>
                                    <span class="block truncate font-mono text-xs text-bridge-muted">{{ group.chatId }}</span>
                                </span>
                            </button>
                            <Button
                                variant="outlined"
                                :size="40"
                                shape="pill"
                                class="bridge-mint-squishy h-10 shrink-0 border-bridge-border bg-bridge-surface-subtle/80 px-3.5 text-bridge-ink hover:bg-bridge-accent-soft"
                                :aria-hidden="true"
                                tabindex="-1"
                                @click="emit('settings', group.chatId)"
                            >
                                <Icon
                                    name="askx-actions:settings"
                                    class="size-4"
                                />{{ t('bridge.settingsNav') }}
                            </Button>
                        </div>
                        <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-bridge-border-soft pt-2.5 text-xs">
                            <div class="flex min-w-0 flex-wrap items-center gap-1.5">
                                <template v-if="summaryFor(group.chatId)?.activeProject">
                                    <span class="inline-flex max-w-48 items-center gap-1.5 truncate rounded-full bg-bridge-accent-soft px-2.5 py-0.5 font-medium text-bridge-accent">
                                        <span class="size-1.5 shrink-0 rounded-full bg-current" />
                                        <span class="truncate">{{ summaryFor(group.chatId)!.activeProject!.name }}</span>
                                    </span>
                                    <span
                                        v-if="summaryFor(group.chatId)!.historyCount"
                                        class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted"
                                    >{{ t('bridge.historyCount', { count: summaryFor(group.chatId)!.historyCount }) }}</span>
                                </template>
                                <template v-else-if="summaryFor(group.chatId)?.historyCount">
                                    <span class="text-bridge-muted">{{ t('bridge.noActiveShort') }}</span>
                                    <span class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted">
                                        {{ t('bridge.historyOnlyCount', { count: summaryFor(group.chatId)!.historyCount }) }}
                                    </span>
                                </template>
                                <span
                                    v-else
                                    class="text-bridge-muted"
                                >{{ t('bridge.unbound') }}</span>
                            </div>
                            <span class="shrink-0 whitespace-nowrap text-bridge-muted">
                                {{ formatUpdatedAt(group.updatedAt) }}
                            </span>
                        </div>
                    </article>
                </div>

                <!-- 桌面端表格 -->
                <div class="hidden min-w-[32rem] sm:block">
                    <table class="w-full table-fixed">
                        <thead class="text-xs text-muted-foreground">
                            <tr>
                                <th
                                    scope="col"
                                    class="w-[38%] px-3 py-3 text-left font-medium"
                                >
                                    {{ t('bridge.groupInfo') }}
                                </th>
                                <th
                                    scope="col"
                                    class="w-[30%] px-3 py-3 text-left font-medium"
                                >
                                    {{ t('bridge.currentProjectColumn') }}
                                </th>
                                <th
                                    scope="col"
                                    class="w-40 px-3 py-3 text-left font-medium"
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
                                    class="w-14 px-3 py-3"
                                />
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-if="!groups.length">
                                <td
                                    colspan="4"
                                    class="px-3 py-10 text-center"
                                >
                                    <div class="flex flex-col items-center gap-2.5 text-sm text-bridge-muted">
                                        <span>{{ search.trim() ? t('bridge.noSearchResults') : t('bridge.noGroups') }}</span>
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
                                v-for="group in groups"
                                :key="group.chatId"
                                class="cursor-pointer border-b border-bridge-border-soft transition-colors last:border-0 hover:bg-bridge-surface-subtle/50"
                                :class="selectedChatId === group.chatId ? 'bg-bridge-surface-subtle/80' : ''"
                                @click="emit('settings', group.chatId)"
                            >
                                <td class="px-3 py-3">
                                    <button
                                        type="button"
                                        class="group flex w-full min-w-0 items-center gap-3 rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        :aria-label="`${t('bridge.groupBindingsTitle')} · ${group.name}`"
                                        @click.stop="emit('settings', group.chatId)"
                                    >
                                        <span
                                            class="flex size-9 shrink-0 items-center justify-center rounded-2xl"
                                            :class="summaryFor(group.chatId)?.activeProject ? 'bg-bridge-accent text-bridge-accent-fg' : 'bg-bridge-accent-soft text-bridge-accent'"
                                        >
                                            <Icon
                                                name="askx-objects:users"
                                                class="size-4"
                                            />
                                        </span>
                                        <span class="min-w-0 flex-1 space-y-1">
                                            <span class="block truncate text-sm font-semibold text-bridge-ink">{{ group.name }}</span>
                                            <span class="block truncate font-mono text-xs text-bridge-muted">{{ group.chatId }}</span>
                                        </span>
                                    </button>
                                </td>
                                <td class="px-3 py-3">
                                    <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                        <template v-if="summaryFor(group.chatId)?.activeProject">
                                            <span
                                                class="inline-flex max-w-44 items-center gap-1.5 truncate rounded-full bg-bridge-accent-soft px-2.5 py-0.5 font-medium text-bridge-accent"
                                                :title="summaryFor(group.chatId)!.activeProject!.name"
                                            >
                                                <span class="size-1.5 shrink-0 rounded-full bg-current" />
                                                <span class="truncate">{{ summaryFor(group.chatId)!.activeProject!.name }}</span>
                                            </span>
                                            <span
                                                v-if="summaryFor(group.chatId)!.historyCount"
                                                class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted"
                                            >{{ t('bridge.historyCount', { count: summaryFor(group.chatId)!.historyCount }) }}</span>
                                        </template>
                                        <template v-else-if="summaryFor(group.chatId)?.historyCount">
                                            <span class="text-bridge-muted">{{ t('bridge.noActiveShort') }}</span>
                                            <span class="rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] text-bridge-muted">
                                                {{ t('bridge.historyOnlyCount', { count: summaryFor(group.chatId)!.historyCount }) }}
                                            </span>
                                        </template>
                                        <span
                                            v-else
                                            class="text-bridge-muted"
                                        >{{ t('bridge.unbound') }}</span>
                                    </div>
                                </td>
                                <td class="whitespace-nowrap px-3 py-3 text-xs text-muted-foreground">
                                    {{ formatUpdatedAt(group.updatedAt) }}
                                </td>
                                <td class="px-3 py-3 text-right">
                                    <span
                                        class="inline-flex size-8 items-center justify-center rounded-full text-bridge-muted"
                                        aria-hidden="true"
                                    >
                                        <Icon
                                            name="askx-actions:settings"
                                            class="size-4"
                                        />
                                    </span>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </ScrollArea>
        </div>
        <slot v-else />
    </div>
</template>
