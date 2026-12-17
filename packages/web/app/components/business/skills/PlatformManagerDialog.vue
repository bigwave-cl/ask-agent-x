<script setup lang="ts">
import type {
    EndpointLinkAction,
    SkillPlatformId,
    SkillPlatformStatus,
    SkillsBootstrap,
} from '@askx/module-skills/skill-types'
import { getSkillPlatformPresentation } from '@/lib/skillPlatformPresentation'

/** 平台管理弹窗筛选维度。 */
type PlatformFilter = 'all' | 'connected' | 'custom' | 'unconfigured'

/** 全平台管理弹窗属性。 */
interface Props {
    /** 弹窗开关状态。 */
    open: boolean
    /** Skills 初始化及全部已注册平台状态。 */
    bootstrap: SkillsBootstrap
    /** 当前启用的扫描平台列表。 */
    configuredPlatforms: SkillPlatformId[]
    /** 是否有后台请求正在执行。 */
    busy?: boolean
}

const props = withDefaults(defineProps<Props>(), { busy: false })
const emit = defineEmits<{
    /** 同步弹窗开关状态。 */
    'update:open': [value: boolean]
    /** 只扫描并导入指定平台。 */
    'platform-action': [platform: SkillPlatformId]
    /** 为尚未接入的平台创建受管根目录软链。 */
    'platform-bind': [platform: SkillPlatformId]
    /** 停用、恢复或删除指定接入端的受管根目录软链。 */
    'endpoint-link-action': [platform: SkillPlatformId, action: EndpointLinkAction]
    /** 打开新增自定义 Agent 平台弹窗。 */
    'add-platform': []
    /** 打开编辑或覆盖指定平台配置弹窗。 */
    'edit-platform': [platform: SkillPlatformStatus]
}>()

const { t } = useI18n()
const search = ref('')
const activeFilter = ref<PlatformFilter>('all')

watch(() => props.open, isOpen => {
    if (isOpen) {
        search.value = ''
        activeFilter.value = 'all'
    }
})

/** 判断平台是否已被当前 manifest 纳入绑定。 */
function isConfigured(platform: SkillPlatformId): boolean {
    return (props.bootstrap.endpointBindings ?? []).some(binding => binding.platform === platform)
}

/** 返回平台最新的接入状态。 */
function connectionStatus(platform: SkillPlatformId): 'connected' | 'suspended' | 'failed' | 'broken' | 'pending' {
    return props.bootstrap.platformHealth.find(health => health.platform === platform)?.status
      ?? (isConfigured(platform) ? 'broken' : 'pending')
}

/** 返回平台当前根目录代理状态文案。 */
function connectionLabel(platform: SkillPlatformId): string {
    const status = connectionStatus(platform)
    if (status === 'connected') return t('skills.rootConnected')
    if (status === 'suspended') return t('skills.rootSuspended')
    if (status === 'failed') return t('skills.rootFailed')
    if (status === 'broken') return t('skills.rootBroken')
    if (props.configuredPlatforms.includes(platform)) return t('skills.rootPending')
    return t('skills.unconfigured')
}

/** 返回平台来源标记文案。 */
function platformSourceBadge(platform: SkillPlatformStatus): string {
    if (platform.overridden) return t('skills.sourceOverridden')
    return t(platform.source === 'user' ? 'skills.sourceCustom' : 'skills.sourceBuiltin')
}

/** 返回平台导入操作文案。 */
function platformActionLabel(platform: SkillPlatformId): string {
    return ['failed', 'broken'].includes(connectionStatus(platform)) ? t('skills.retryPlatformImport') : t('skills.importPlatform')
}

/** 返回受管平台当前可执行的往返软链状态操作。 */
function toggleLinkAction(platform: SkillPlatformId): Exclude<EndpointLinkAction, 'delete'> {
    return connectionStatus(platform) === 'suspended' ? 'resume' : 'suspend'
}

/** 排序后的完整平台列表：已绑定平台优先，其次自定义平台，再次内置平台。 */
const orderedPlatforms = computed(() => {
    const rank = (entry: SkillPlatformStatus): number => {
        const status = connectionStatus(entry.id)
        if (status === 'connected') return 0
        if (isConfigured(entry.id)) return 1
        if (entry.source === 'user') return 2
        if (entry.installed) return 3
        return 4
    }
    return [...props.bootstrap.platforms].sort((left, right) => {
        const diff = rank(left) - rank(right)
        return diff !== 0 ? diff : left.name.localeCompare(right.name)
    })
})

const connectedTotal = computed(() =>
    props.bootstrap.platforms.filter(entry => isConfigured(entry.id)).length,
)

const customTotal = computed(() =>
    props.bootstrap.platforms.filter(entry => entry.source === 'user').length,
)

const filterOptions = computed<Array<{ id: PlatformFilter, label: string, count: number }>>(() => [
    { id: 'all', label: t('skills.filterAll'), count: props.bootstrap.platforms.length },
    { id: 'connected', label: t('skills.platformFilterBound'), count: connectedTotal.value },
    { id: 'custom', label: t('skills.platformFilterCustom'), count: customTotal.value },
    {
        id: 'unconfigured',
        label: t('skills.unconfigured'),
        count: props.bootstrap.platforms.length - connectedTotal.value,
    },
])

/** 经搜索与标签筛选后的平台集合。 */
const filteredPlatforms = computed(() => {
    const keyword = search.value.trim().toLocaleLowerCase()
    return orderedPlatforms.value.filter(entry => {
        if (activeFilter.value === 'connected' && !isConfigured(entry.id)) return false
        if (activeFilter.value === 'custom' && entry.source !== 'user') return false
        if (activeFilter.value === 'unconfigured' && isConfigured(entry.id)) return false
        if (!keyword) return true
        return entry.name.toLocaleLowerCase().includes(keyword)
          || entry.id.toLocaleLowerCase().includes(keyword)
          || entry.skillsDir.toLocaleLowerCase().includes(keyword)
    })
})
</script>

<template>
    <CsResponsiveOverlayDialogDrawer
        :open="open"
        :title="t('skills.platformManagerTitle')"
        :description="t('skills.platformManagerDescription')"
        :dismissible="!busy"
        :close-disabled="busy"
        :close-label="t('common.close')"
        :dialog="{ content: { class: 'max-w-[calc(100vw-2rem)] sm:max-w-[min(64rem,calc(100vw-2rem))]' } }"
        :drawer="{ root: { handleOnly: true }, content: { class: '[&>div:first-child]:hidden' } }"
        body-class="grid gap-4 p-4 sm:p-6"
        @update:open="emit('update:open', $event)"
    >
        <template #trigger>
            <button
                type="button"
                tabindex="-1"
                aria-hidden="true"
                class="sr-only"
            >
                {{ t('skills.platformManagerTitle') }}
            </button>
        </template>

        <div class="flex flex-col gap-3 rounded-2xl border bg-muted/25 p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div class="flex flex-wrap items-center gap-1.5">
                <button
                    v-for="option in filterOptions"
                    :key="option.id"
                    type="button"
                    class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition"
                    :class="activeFilter === option.id
                        ? 'border-ds-border-brand-85 bg-ds-fill-brand-transparent-10 text-ds-text-brand'
                        : 'border-transparent bg-background/70 text-muted-foreground hover:border-border hover:text-foreground'"
                    @click="activeFilter = option.id"
                >
                    <span>{{ option.label }}</span>
                    <span class="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none">{{ option.count }}</span>
                </button>
            </div>

            <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
                <label class="flex h-9 items-center gap-2 rounded-xl border bg-background px-3 focus-within:ring-2 focus-within:ring-ring/40 sm:w-56">
                    <Icon
                        name="askx-actions:search"
                        class="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                    />
                    <input
                        v-model="search"
                        class="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                        :placeholder="t('skills.searchPlatformsPlaceholder')"
                    >
                </label>

                <Button
                    :size="36"
                    :disabled="busy"
                    data-testid="add-agent-platform-btn"
                    @click="emit('add-platform')"
                >
                    <Icon name="askx-actions:add-agent" />
                    {{ t('skills.addAgentPlatform') }}
                </Button>
            </div>
        </div>

        <ScrollArea class="h-[min(32rem,56svh)] pr-1">
            <div
                v-if="filteredPlatforms.length"
                class="grid grid-cols-1 gap-3 md:grid-cols-2"
            >
                <article
                    v-for="platform in filteredPlatforms"
                    :key="platform.id"
                    class="group flex min-w-0 flex-col justify-between gap-3 rounded-2xl border bg-card p-4 transition hover:border-primary/40 hover:shadow-sm"
                    :class="connectionStatus(platform.id) === 'connected' ? 'border-ds-border-brand-85/60 bg-ds-fill-brand-transparent-5' : ''"
                    :data-platform-card="platform.id"
                >
                    <div class="flex min-w-0 items-start gap-3">
                        <span class="grid size-11 shrink-0 place-items-center rounded-xl border bg-background text-foreground shadow-xs">
                            <Icon
                                :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                                class="size-5.5"
                                aria-hidden="true"
                            />
                        </span>
                        <div class="grid min-w-0 flex-1 gap-1">
                            <div class="flex min-w-0 items-center justify-between gap-2">
                                <div class="flex min-w-0 items-center gap-1.5">
                                    <strong class="truncate text-sm text-foreground">{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                                    <Badge
                                        variant="outline"
                                        class="shrink-0 px-1.5 py-0 text-[10px]"
                                    >
                                        {{ platformSourceBadge(platform) }}
                                    </Badge>
                                </div>
                                <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    :disabled="busy"
                                    :aria-label="t('skills.editAgentPlatform')"
                                    @click="emit('edit-platform', platform)"
                                >
                                    <Icon
                                        name="askx-actions:edit"
                                        class="size-3.5"
                                    />
                                </Button>
                            </div>
                            <code
                                class="block min-w-0 truncate font-mono text-[10px] leading-4 text-muted-foreground"
                                :title="platform.skillsDir"
                            >{{ platform.skillsDir }}</code>
                            <div class="mt-0.5 flex flex-wrap items-center gap-2">
                                <Badge
                                    :variant="connectionStatus(platform.id) === 'connected' || connectionStatus(platform.id) === 'suspended'
                                        ? 'secondary'
                                        : ['failed', 'broken'].includes(connectionStatus(platform.id))
                                            ? 'destructive'
                                            : 'outline'"
                                >
                                    <span
                                        v-if="connectionStatus(platform.id) === 'connected'"
                                        class="size-1.5 rounded-full bg-success"
                                    />
                                    {{ connectionLabel(platform.id) }}
                                </Badge>
                                <span class="text-[11px] text-muted-foreground">
                                    {{ platform.installed ? t('skills.installed') : t('skills.unavailable') }}
                                </span>
                            </div>
                        </div>
                    </div>

                    <div
                        v-if="bootstrap.initialized"
                        class="flex flex-wrap items-center justify-end gap-1.5 border-t pt-3"
                    >
                        <Button
                            size="default"
                            variant="outline"
                            :disabled="busy"
                            @click="emit('platform-action', platform.id)"
                        >
                            <Icon
                                name="askx-actions:refresh"
                                :class="['size-3.5', { 'animate-spin': busy }]"
                            />
                            {{ platformActionLabel(platform.id) }}
                        </Button>
                        <template v-if="isConfigured(platform.id)">
                            <Button
                                size="default"
                                variant="outline"
                                :disabled="busy"
                                @click="emit('endpoint-link-action', platform.id, toggleLinkAction(platform.id))"
                            >
                                <Icon
                                    :name="connectionStatus(platform.id) === 'suspended' ? 'askx-actions:refresh' : 'askx-status:prohibited'"
                                    class="size-3.5"
                                />
                                {{ connectionStatus(platform.id) === 'suspended' ? t('skills.resumePlatformLink') : t('skills.suspendPlatformLink') }}
                            </Button>
                            <TooltipProvider :delay-duration="150">
                                <Tooltip>
                                    <TooltipTrigger as-child>
                                        <Button
                                            size="icon-sm"
                                            variant="ghost"
                                            class="text-destructive hover:text-destructive"
                                            :disabled="busy"
                                            :aria-label="t('skills.deleteEndpointLink')"
                                            @click="emit('endpoint-link-action', platform.id, 'delete')"
                                        >
                                            <Icon
                                                name="askx-actions:delete"
                                                class="size-3.5"
                                            />
                                        </Button>
                                    </TooltipTrigger>
                                    <TooltipContent
                                        side="top"
                                        :side-offset="8"
                                    >
                                        {{ t('skills.deleteEndpointLinkTip') }}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        </template>
                        <Button
                            v-else
                            size="default"
                            variant="outline"
                            :disabled="busy || !platform.linkSupported"
                            @click="emit('platform-bind', platform.id)"
                        >
                            <Icon
                                name="askx-objects:file-link"
                                class="size-3.5"
                            />
                            {{ t('skills.bindPlatformLink') }}
                        </Button>
                    </div>

                    <div
                        v-else
                        class="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-[11px] text-muted-foreground"
                    >
                        <span class="flex items-center gap-1.5">
                            <i
                                class="size-1.5 rounded-full"
                                :class="platform.skillsDirExists ? 'bg-success' : 'bg-muted-foreground/40'"
                            />
                            {{ platform.skillsDirExists ? t('skills.directoryReady') : t('skills.directoryMissing') }}
                        </span>
                        <span class="flex items-center gap-1.5">
                            <i
                                class="size-1.5 rounded-full"
                                :class="platform.linkSupported ? 'bg-primary' : 'bg-warning'"
                            />
                            {{ platform.linkSupported ? t('skills.linkReady') : t('skills.linkBlocked') }}
                        </span>
                    </div>
                </article>
            </div>
            <div
                v-else
                class="grid min-h-56 place-items-center rounded-2xl border border-dashed p-8 text-center"
            >
                <div class="max-w-xs">
                    <Icon
                        name="askx-objects:agent"
                        class="mx-auto size-7 text-muted-foreground"
                    />
                    <p class="mt-3 text-sm font-medium">
                        {{ t('skills.noMatchingPlatforms') }}
                    </p>
                    <p class="mt-1 text-xs text-muted-foreground">
                        {{ t('skills.noMatchingPlatformsDescription') }}
                    </p>
                </div>
            </div>
        </ScrollArea>

        <template #footer>
            <span class="text-xs text-muted-foreground">
                {{ t('skills.platformManagerSummary', { total: bootstrap.platforms.length, connected: connectedTotal }) }}
            </span>
            <Button
                variant="outline"
                :size="36"
                :disabled="busy"
                @click="emit('update:open', false)"
            >
                {{ t('common.close') }}
            </Button>
        </template>
    </CsResponsiveOverlayDialogDrawer>
</template>
