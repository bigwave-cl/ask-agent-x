<script setup lang="ts">
import Button from '@/components/ui/button/Button.vue'
import Input from '@/components/ui/input/Input.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import Tooltip from '@/components/ui/tooltip/Tooltip.vue'
import TooltipTrigger from '@/components/ui/tooltip/TooltipTrigger.vue'
import TooltipContent from '@/components/ui/tooltip/TooltipContent.vue'
import Tabs from '@/components/ui/tabs/Tabs.vue'
import TabsList from '@/components/ui/tabs/TabsList.vue'
import TabsTrigger from '@/components/ui/tabs/TabsTrigger.vue'
/** 只读群列表与页级分类。 */
const props = defineProps<{
    /** 当前路由展示的管理分类。 */
    mode: 'groups' | 'projects'
    /** 是否展示分类入口。 */
    showModeTabs: boolean
    /** 可搜索排序的群组记录。 */
    groups: { chatId: string, name: string, updatedAt?: string | null }[]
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
/** 页面显示的群组按管理资料最近更新时间排序。 */
const groups = computed(() => [...props.groups]
    .filter(group => `${group.name} ${group.chatId}`.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))
    .sort((left, right) => {
        /** 无记录或非法日期始终排在有效时间之后。 */
        const leftTime = left.updatedAt ? Date.parse(left.updatedAt) : Number.NaN
        /** 右侧记录的有效时间戳。 */
        const rightTime = right.updatedAt ? Date.parse(right.updatedAt) : Number.NaN
        if (!Number.isFinite(leftTime)) return Number.isFinite(rightTime) ? 1 : 0
        if (!Number.isFinite(rightTime)) return -1
        return sortDirection.value === 'desc' ? rightTime - leftTime : leftTime - rightTime
    }))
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
                <Button
                    variant="outlined"
                    :size="40"
                    shape="pill"
                    class="bridge-mint-squishy w-full border-bridge-border bg-card text-bridge-ink hover:bg-bridge-surface-subtle sm:ml-auto sm:w-auto"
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
            <ScrollArea
                class="min-h-0 flex-1"
                viewport-class="p-1 [&>div]:!block [&>div]:!w-full [&>div]:!min-w-0 sm:[&>div]:!w-auto sm:[&>div]:!min-w-full"
                orientation="both"
            >
                <!-- 移动端无横向滚动卡片列表 -->
                <div class="min-w-0 space-y-2.5 sm:hidden">
                    <article
                        v-for="group in groups"
                        :key="group.chatId"
                        class="min-w-0 overflow-hidden rounded-[22px] border-[1.5px] border-bridge-border-soft bg-card p-3.5 shadow-[var(--ds-color-bridge-jelly-shadow)]"
                    >
                        <div class="flex items-start justify-between gap-3">
                            <button
                                type="button"
                                class="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                :aria-label="`${t('bridge.projectSettings')} · ${group.name}`"
                                @click="emit('settings', group.chatId)"
                            >
                                <span class="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-bridge-accent-soft text-bridge-accent">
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
                                :size="36"
                                shape="pill"
                                class="bridge-mint-squishy shrink-0 border-bridge-border bg-bridge-surface-subtle/80 text-bridge-ink hover:bg-bridge-accent-soft"
                                :aria-label="`${t('bridge.projectSettings')} · ${group.name}`"
                                @click="emit('settings', group.chatId)"
                            >
                                <Icon
                                    name="askx-actions:settings"
                                    class="size-4"
                                />{{ t('bridge.settingsNav') }}
                            </Button>
                        </div>
                        <p class="mt-2.5 border-t border-dashed border-bridge-border-soft pt-2 text-xs text-bridge-muted">
                            {{ t('bridge.updatedAt') }} · {{ formatUpdatedAt(group.updatedAt) }}
                        </p>
                    </article>
                </div>

                <!-- 桌面端表格 -->
                <div
                    class="hidden min-w-[32rem] sm:block"
                >
                    <table class="w-full table-fixed">
                        <thead class="text-xs text-muted-foreground">
                            <tr>
                                <th
                                    scope="col"
                                    class="px-3 py-3 text-left font-medium"
                                >
                                    {{ t('bridge.groupInfo') }}
                                </th>
                                <th
                                    scope="col"
                                    class="w-44 px-3 py-3 text-left font-medium"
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
                                    class="w-16 px-3 py-3"
                                />
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="group in groups"
                                :key="group.chatId"
                                class="border-b border-bridge-border-soft transition-colors last:border-0 hover:bg-bridge-surface-subtle/50"
                            >
                                <td class="px-3 py-3">
                                    <button
                                        type="button"
                                        class="group flex w-full min-w-0 items-center gap-3 rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        :aria-label="`${t('bridge.projectSettings')} · ${group.name}`"
                                        @click="emit('settings', group.chatId)"
                                    >
                                        <span class="flex size-9 shrink-0 items-center justify-center rounded-2xl bg-bridge-accent-soft text-bridge-accent">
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
                                <td class="px-3 py-3 text-xs text-muted-foreground">
                                    {{ formatUpdatedAt(group.updatedAt) }}
                                </td>
                                <td class="px-3 py-3 text-right">
                                    <Tooltip>
                                        <TooltipTrigger as-child>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                class="text-muted-foreground hover:text-ds-text-brand"
                                                :aria-label="`${t('bridge.projectSettings')} · ${group.name}`"
                                                @click.stop="emit('settings', group.chatId)"
                                            >
                                                <Icon
                                                    name="askx-actions:settings"
                                                    class="size-4"
                                                />
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent>{{ t('bridge.projectSettings') }}</TooltipContent>
                                    </Tooltip>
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
