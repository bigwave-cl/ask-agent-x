<script setup lang="ts">
import type {
    SkillPlatformId,
    SkillPlatformStatus,
    SkillsBootstrap,
} from '@askx/module-skills/skill-types'
import type { SkillsUiVariant } from '@/composables/useSkillsUiVariant'
import { getSkillPlatformPresentation } from '@/lib/skillPlatformPresentation'

/** Skills 管理页总览属性。 */
interface Props {
    /** Skills 初始化和平台状态。 */
    bootstrap: SkillsBootstrap
    /** 当前启用的管理平台列表。 */
    configuredPlatforms: SkillPlatformId[]
    /** 当前激活的页面布局与美学版本。 */
    variant?: SkillsUiVariant
    /** 是否正在读取或扫描。 */
    busy?: boolean
}

const props = withDefaults(defineProps<Props>(), {
    variant: 'orbital',
    busy: false,
})

const emit = defineEmits<{
    /** 打开初始化或重新扫描流程。 */
    action: []
    /** 打开完整平台管理弹窗。 */
    'open-platform-manager': []
    /** 直接打开新增 Agent 平台弹窗。 */
    'add-platform': []
}>()

const { t } = useI18n()
const toast = useToast()

/** 统一源目录绝对路径。 */
const canonicalSkillsDir = computed(() => props.bootstrap.canonicalSkillsDir || '~/.askx/skills')

/** 判断平台是否已被当前 manifest 纳入绑定。 */
function isBound(platform: SkillPlatformId): boolean {
    return (props.bootstrap.endpointBindings ?? []).some(binding => binding.platform === platform)
}

/** 返回平台最新的接入状态。 */
function connectionStatus(platform: SkillPlatformId): 'connected' | 'suspended' | 'failed' | 'broken' | 'pending' {
    return props.bootstrap.platformHealth.find(health => health.platform === platform)?.status
      ?? (isBound(platform) ? 'broken' : 'pending')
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

/** 返回连接状态小圆点语义颜色类名。 */
function statusDotClass(platform: SkillPlatformId): string {
    const status = connectionStatus(platform)
    if (status === 'connected') return 'bg-success'
    if (status === 'suspended') return 'bg-warning'
    if (status === 'failed' || status === 'broken') return 'bg-destructive'
    return 'bg-muted-foreground/45'
}

/** 已绑定的接入平台列表，按健康与连接状态排序。 */
const boundPlatforms = computed<SkillPlatformStatus[]>(() => {
    const rank = (status: ReturnType<typeof connectionStatus>): number => {
        if (status === 'connected') return 0
        if (status === 'broken' || status === 'failed') return 1
        return 2
    }
    return props.bootstrap.platforms
        .filter(entry => isBound(entry.id))
        .sort((left, right) => rank(connectionStatus(left.id)) - rank(connectionStatus(right.id)))
})

/** 当前正常接入的平台数。 */
const connectedCount = computed(() =>
    boundPlatforms.value.filter(entry => connectionStatus(entry.id) === 'connected').length,
)

/** 主页图标区折叠展示的最多图标数。 */
const MAX_VISIBLE_DOCK_ICONS = 6

const visibleBoundPlatforms = computed(() => boundPlatforms.value.slice(0, MAX_VISIBLE_DOCK_ICONS))
const overflowBoundCount = computed(() => Math.max(0, boundPlatforms.value.length - MAX_VISIBLE_DOCK_ICONS))

const sharedSkillCount = computed(() =>
    props.bootstrap.managedSkills.filter(skill => skill.kind !== 'system').length,
)
const localSkillCount = computed(() => (props.bootstrap.localSkills ?? []).length)

/** 复制统一源目录路径到剪贴板。 */
async function copyCanonicalPath(): Promise<void> {
    if (await useCopyText(canonicalSkillsDir.value)) {
        toast.success(t('skills.canonicalPathCopied'))
    }
}
</script>

<template>
    <!-- 版本一：精密控制轨道风（单条水平仪表控制台 + 已接入图标折叠坞） -->
    <section
        v-if="variant === 'orbital'"
        data-skills-variant="orbital"
        class="relative overflow-hidden rounded-[24px] border border-ds-border-subtle-10 bg-card/90 shadow-sm backdrop-blur-sm"
    >
        <div class="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-br from-ds-fill-brand-transparent-10 via-ds-fill-brand-transparent-5 to-transparent" />
        <div
            class="pointer-events-none absolute inset-0 opacity-20 [background-image:radial-gradient(circle,color-mix(in_srgb,var(--foreground)_22%,transparent)_0.7px,transparent_0.8px)] [background-size:20px_20px] [mask-image:linear-gradient(to_bottom,black,transparent_78%)]"
            aria-hidden="true"
        />

        <div class="relative grid min-w-0 grid-cols-1 gap-5 p-5 sm:p-6 lg:grid-cols-[minmax(0,1.05fr)_auto_minmax(0,1fr)] lg:items-center lg:gap-6">
            <!-- 左侧：统一源状态与路径 -->
            <div class="grid min-w-0 grid-cols-1 gap-3">
                <div class="flex flex-wrap items-center gap-2.5">
                    <span class="grid size-9 shrink-0 place-items-center rounded-xl bg-ds-fill-brand-transparent-10 text-ds-text-brand">
                        <Icon
                            name="askx-objects:file"
                            class="size-4.5"
                            aria-hidden="true"
                        />
                    </span>
                    <div class="min-w-0">
                        <span class="block font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-ds-text-brand">{{ t('skills.canonicalEyebrow') }}</span>
                        <div class="flex flex-wrap items-center gap-2">
                            <h2 class="text-base font-semibold tracking-[-0.02em] sm:text-lg">
                                {{ t('skills.canonicalTitle') }}
                            </h2>
                            <Badge :variant="bootstrap.initialized ? 'secondary' : 'outline'">
                                <span
                                    class="size-1.5 rounded-full"
                                    :class="bootstrap.initialized ? 'bg-success animate-node-pulse' : 'bg-warning'"
                                />
                                {{ bootstrap.initialized ? t('skills.initialized') : t('skills.notInitialized') }}
                            </Badge>
                        </div>
                    </div>
                </div>

                <div class="flex min-w-0 flex-wrap items-center gap-2">
                    <button
                        type="button"
                        class="group flex min-w-0 max-w-full items-center gap-2 rounded-xl border bg-background/85 px-3 py-2 text-left transition hover:border-primary/40 hover:bg-background"
                        :title="t('skills.copyCanonicalPath')"
                        data-testid="copy-canonical-path-btn"
                        @click="copyCanonicalPath"
                    >
                        <code class="min-w-0 truncate font-mono text-xs text-foreground">{{ canonicalSkillsDir }}</code>
                        <Icon
                            name="askx-actions:copy"
                            class="size-3.5 shrink-0 text-muted-foreground transition group-hover:text-primary"
                            aria-hidden="true"
                        />
                    </button>
                </div>

                <p class="text-xs leading-5 text-muted-foreground">
                    {{ bootstrap.initialized ? t('skills.canonicalReadyHint') : t('skills.canonicalPendingHint') }}
                </p>
            </div>

            <div
                class="hidden h-20 w-px bg-border lg:block"
                aria-hidden="true"
            />

            <!-- 右侧：仅折叠展示已接入平台图标 + 管理平台入口 -->
            <div class="flex min-w-0 flex-col justify-between gap-4 border-t pt-4 lg:border-t-0 lg:pt-0">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <strong class="text-sm font-semibold">{{ t('skills.connectedEndpointsTitle') }}</strong>
                        <Badge
                            variant="outline"
                            class="font-mono text-[11px] tabular-nums"
                        >
                            {{ connectedCount }} / {{ bootstrap.platforms.length }}
                        </Badge>
                    </div>
                    <Button
                        :size="36"
                        variant="outline"
                        :disabled="busy"
                        data-testid="open-platform-manager-btn"
                        @click="emit('open-platform-manager')"
                    >
                        <Icon name="askx-actions:settings" />
                        {{ t('skills.managePlatforms') }}
                    </Button>
                </div>

                <TooltipProvider :delay-duration="120">
                    <div class="flex flex-wrap items-center gap-2.5">
                        <template v-if="visibleBoundPlatforms.length">
                            <Tooltip
                                v-for="platform in visibleBoundPlatforms"
                                :key="platform.id"
                            >
                                <TooltipTrigger as-child>
                                    <button
                                        type="button"
                                        class="relative grid size-11 shrink-0 place-items-center rounded-2xl border bg-background/90 text-foreground shadow-xs transition duration-150 hover:-translate-y-0.5 hover:border-primary/55 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        :data-connected-platform-icon="platform.id"
                                        :aria-label="`${getSkillPlatformPresentation(platform.id, platform.name).name} · ${connectionLabel(platform.id)}`"
                                        @click="emit('open-platform-manager')"
                                    >
                                        <Icon
                                            :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                                            class="size-5"
                                            aria-hidden="true"
                                        />
                                        <span
                                            class="absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-card"
                                            :class="statusDotClass(platform.id)"
                                        />
                                    </button>
                                </TooltipTrigger>
                                <TooltipContent
                                    side="top"
                                    :side-offset="8"
                                >
                                    <div class="grid gap-0.5 text-xs">
                                        <strong class="font-semibold">{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                                        <span>{{ connectionLabel(platform.id) }}</span>
                                        <span class="font-mono text-[10px] opacity-80">{{ platform.skillsDir }}</span>
                                    </div>
                                </TooltipContent>
                            </Tooltip>

                            <button
                                v-if="overflowBoundCount > 0"
                                type="button"
                                class="grid h-11 min-w-11 shrink-0 place-items-center rounded-2xl border border-dashed bg-muted/40 px-2.5 font-mono text-xs font-semibold text-muted-foreground transition hover:border-primary/50 hover:text-foreground"
                                @click="emit('open-platform-manager')"
                            >
                                +{{ overflowBoundCount }}
                            </button>
                        </template>

                        <button
                            v-else
                            type="button"
                            class="flex min-h-11 flex-1 items-center justify-between gap-3 rounded-2xl border border-dashed bg-background/60 px-3.5 py-2 text-left text-xs text-muted-foreground transition hover:border-primary/45 hover:text-foreground"
                            @click="bootstrap.initialized ? emit('open-platform-manager') : emit('action')"
                        >
                            <span>{{ t('skills.noConnectedEndpointsHint', { total: bootstrap.platforms.length }) }}</span>
                            <Icon
                                name="askx-navigation:arrow-right"
                                class="size-3.5 shrink-0"
                            />
                        </button>

                        <Button
                            v-if="!bootstrap.initialized"
                            :size="36"
                            :disabled="busy"
                            @click="emit('action')"
                        >
                            <Icon name="askx-actions:adjust" />
                            {{ t('skills.startSetup') }}
                        </Button>
                    </div>
                </TooltipProvider>
            </div>
        </div>
    </section>

    <!-- 版本二：瑞士极简排版风（去冗余框线、锐利 1px 分割与强排版比例） -->
    <section
        v-else-if="variant === 'editorial'"
        data-skills-variant="editorial"
        class="border-y border-border/90 bg-transparent py-6"
    >
        <div class="grid min-w-0 grid-cols-1 gap-7 lg:grid-cols-[minmax(0,1.1fr)_1px_minmax(0,0.9fr)] lg:items-start lg:gap-8">
            <div class="grid min-w-0 grid-cols-1 gap-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">01 // {{ t('skills.canonicalTitle') }}</span>
                    <span
                        class="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium"
                        :class="bootstrap.initialized ? 'text-success' : 'text-warning'"
                    >
                        <span
                            class="size-1.5 rounded-full bg-current"
                        />
                        {{ bootstrap.initialized ? t('skills.initialized') : t('skills.notInitialized') }}
                    </span>
                </div>

                <button
                    type="button"
                    class="group flex min-w-0 items-center justify-between gap-3 border-b border-border/80 pb-2.5 text-left transition hover:border-primary"
                    :title="t('skills.copyCanonicalPath')"
                    data-testid="copy-canonical-path-btn"
                    @click="copyCanonicalPath"
                >
                    <code class="min-w-0 truncate font-mono text-sm font-semibold tracking-tight text-foreground sm:text-base">{{ canonicalSkillsDir }}</code>
                    <Icon
                        name="askx-actions:copy"
                        class="size-4 shrink-0 text-muted-foreground transition group-hover:text-primary"
                        aria-hidden="true"
                    />
                </button>

                <p class="max-w-xl text-xs leading-5 text-muted-foreground">
                    {{ bootstrap.initialized ? t('skills.canonicalReadyHint') : t('skills.canonicalPendingHint') }}
                </p>
            </div>

            <div
                class="hidden h-full w-px bg-border/80 lg:block"
                aria-hidden="true"
            />

            <div class="grid min-w-0 grid-cols-1 gap-3.5 border-t border-border/80 pt-5 lg:border-t-0 lg:pt-0">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                        02 // {{ t('skills.connectedEndpointsTitle') }} ({{ connectedCount }}/{{ bootstrap.platforms.length }})
                    </span>
                    <button
                        type="button"
                        class="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-primary underline-offset-4 transition hover:underline disabled:opacity-50"
                        :disabled="busy"
                        data-testid="open-platform-manager-btn"
                        @click="emit('open-platform-manager')"
                    >
                        <Icon
                            name="askx-actions:settings"
                            class="size-3.5"
                            aria-hidden="true"
                        />
                        <span>{{ t('skills.managePlatforms') }}</span>
                        <Icon
                            name="askx-navigation:arrow-right"
                            class="size-3"
                            aria-hidden="true"
                        />
                    </button>
                </div>

                <TooltipProvider :delay-duration="120">
                    <div class="flex flex-wrap items-center gap-2">
                        <template v-if="visibleBoundPlatforms.length">
                            <Tooltip
                                v-for="platform in visibleBoundPlatforms"
                                :key="platform.id"
                            >
                                <TooltipTrigger as-child>
                                    <button
                                        type="button"
                                        class="relative grid size-10 shrink-0 place-items-center rounded-md border border-border bg-background transition hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        :data-connected-platform-icon="platform.id"
                                        :aria-label="`${getSkillPlatformPresentation(platform.id, platform.name).name} · ${connectionLabel(platform.id)}`"
                                        @click="emit('open-platform-manager')"
                                    >
                                        <Icon
                                            :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                                            class="size-4.5"
                                            aria-hidden="true"
                                        />
                                        <span
                                            class="absolute inset-x-1.5 bottom-0.5 h-[2px] rounded-full"
                                            :class="statusDotClass(platform.id)"
                                        />
                                    </button>
                                </TooltipTrigger>
                                <TooltipContent
                                    side="top"
                                    :side-offset="8"
                                >
                                    <div class="grid gap-0.5 text-xs">
                                        <strong>{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                                        <span>{{ connectionLabel(platform.id) }}</span>
                                    </div>
                                </TooltipContent>
                            </Tooltip>

                            <button
                                v-if="overflowBoundCount > 0"
                                type="button"
                                class="grid h-10 min-w-10 shrink-0 place-items-center rounded-md border border-dashed px-2 font-mono text-xs text-muted-foreground hover:border-foreground hover:text-foreground"
                                @click="emit('open-platform-manager')"
                            >
                                +{{ overflowBoundCount }}
                            </button>
                        </template>

                        <button
                            v-else
                            type="button"
                            class="flex min-h-10 flex-1 items-center justify-between gap-2 rounded-md border border-dashed px-3 text-xs text-muted-foreground transition hover:border-foreground hover:text-foreground"
                            @click="bootstrap.initialized ? emit('open-platform-manager') : emit('action')"
                        >
                            <span>{{ t('skills.noConnectedEndpointsHint', { total: bootstrap.platforms.length }) }}</span>
                            <Icon
                                name="askx-navigation:arrow-right"
                                class="size-3.5"
                            />
                        </button>

                        <Button
                            v-if="!bootstrap.initialized"
                            variant="outline"
                            :size="36"
                            class="rounded-md"
                            :disabled="busy"
                            @click="emit('action')"
                        >
                            {{ t('skills.startSetup') }}
                        </Button>
                    </div>
                </TooltipProvider>
            </div>
        </div>
    </section>

    <!-- 版本三：空间 Bento 画廊风（三模块不对称 Bento 矩阵） -->
    <section
        v-else
        data-skills-variant="bento"
        class="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-12"
    >
        <!-- Bento 1：统一源主卡 -->
        <article class="relative flex min-w-0 flex-col justify-between gap-4 overflow-hidden rounded-[26px] border bg-gradient-to-br from-ds-fill-brand-transparent-10 via-card to-card p-5 shadow-sm sm:p-6 lg:col-span-5">
            <div class="flex items-start justify-between gap-3">
                <div class="flex items-center gap-3">
                    <span class="grid size-11 shrink-0 place-items-center rounded-2xl bg-ds-brand-default text-ds-text-inverse shadow-sm">
                        <Icon
                            name="askx-objects:skills"
                            class="size-5"
                            aria-hidden="true"
                        />
                    </span>
                    <div>
                        <span class="block text-[10px] font-semibold uppercase tracking-[0.16em] text-ds-text-brand">{{ t('skills.canonicalEyebrow') }}</span>
                        <h2 class="text-lg font-semibold tracking-[-0.02em]">
                            {{ t('skills.canonicalTitle') }}
                        </h2>
                    </div>
                </div>
                <Badge :variant="bootstrap.initialized ? 'secondary' : 'outline'">
                    <span
                        class="size-1.5 rounded-full"
                        :class="bootstrap.initialized ? 'bg-success' : 'bg-warning'"
                    />
                    {{ bootstrap.initialized ? t('skills.initialized') : t('skills.notInitialized') }}
                </Badge>
            </div>

            <button
                type="button"
                class="group flex min-w-0 items-center justify-between gap-2 rounded-2xl border bg-background/85 px-3.5 py-2.5 text-left transition hover:border-primary/45"
                :title="t('skills.copyCanonicalPath')"
                data-testid="copy-canonical-path-btn"
                @click="copyCanonicalPath"
            >
                <code class="min-w-0 truncate font-mono text-xs font-medium">{{ canonicalSkillsDir }}</code>
                <Icon
                    name="askx-actions:copy"
                    class="size-3.5 shrink-0 text-muted-foreground transition group-hover:text-primary"
                />
            </button>

            <p class="text-xs leading-5 text-muted-foreground">
                {{ bootstrap.initialized ? t('skills.canonicalReadyHint') : t('skills.canonicalPendingHint') }}
            </p>
        </article>

        <!-- Bento 2：已接入平台图标簇 -->
        <article class="flex min-w-0 flex-col justify-between gap-4 rounded-[26px] border bg-card p-5 shadow-sm sm:p-6 lg:col-span-4">
            <div class="flex items-start justify-between gap-3">
                <div>
                    <span class="block text-xs font-medium text-muted-foreground">{{ t('skills.connectedEndpointsTitle') }}</span>
                    <div class="mt-1 flex items-baseline gap-1.5">
                        <strong class="text-3xl font-semibold tracking-tight tabular-nums">{{ connectedCount }}</strong>
                        <span class="font-mono text-xs text-muted-foreground">/ {{ bootstrap.platforms.length }}</span>
                    </div>
                </div>
                <Button
                    :size="36"
                    variant="outline"
                    :disabled="busy"
                    data-testid="open-platform-manager-btn"
                    @click="emit('open-platform-manager')"
                >
                    <Icon name="askx-actions:settings" />
                    {{ t('skills.managePlatforms') }}
                </Button>
            </div>

            <TooltipProvider :delay-duration="120">
                <div class="flex flex-wrap items-center gap-2">
                    <template v-if="visibleBoundPlatforms.length">
                        <Tooltip
                            v-for="platform in visibleBoundPlatforms"
                            :key="platform.id"
                        >
                            <TooltipTrigger as-child>
                                <button
                                    type="button"
                                    class="relative grid size-11 shrink-0 place-items-center rounded-2xl border bg-background text-foreground shadow-xs transition duration-150 hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    :data-connected-platform-icon="platform.id"
                                    :aria-label="`${getSkillPlatformPresentation(platform.id, platform.name).name} · ${connectionLabel(platform.id)}`"
                                    @click="emit('open-platform-manager')"
                                >
                                    <Icon
                                        :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                                        class="size-5"
                                        aria-hidden="true"
                                    />
                                    <span
                                        class="absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-card"
                                        :class="statusDotClass(platform.id)"
                                    />
                                </button>
                            </TooltipTrigger>
                            <TooltipContent
                                side="top"
                                :side-offset="8"
                            >
                                <div class="grid gap-0.5 text-xs">
                                    <strong class="font-semibold">{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                                    <span>{{ connectionLabel(platform.id) }}</span>
                                    <span class="font-mono text-[10px] opacity-80">{{ platform.skillsDir }}</span>
                                </div>
                            </TooltipContent>
                        </Tooltip>
                        <button
                            v-if="overflowBoundCount > 0"
                            type="button"
                            class="grid h-11 min-w-11 shrink-0 place-items-center rounded-2xl border border-dashed bg-muted/40 px-2.5 font-mono text-xs font-semibold text-muted-foreground hover:border-primary/50 hover:text-foreground"
                            @click="emit('open-platform-manager')"
                        >
                            +{{ overflowBoundCount }}
                        </button>
                    </template>
                    <button
                        v-else
                        type="button"
                        class="flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl border border-dashed bg-muted/20 px-3 py-2 text-left text-xs text-muted-foreground transition hover:border-primary/45 hover:text-foreground"
                        @click="emit('open-platform-manager')"
                    >
                        <span>{{ t('skills.noConnectedEndpointsHint', { total: bootstrap.platforms.length }) }}</span>
                        <Icon
                            name="askx-navigation:arrow-right"
                            class="size-3.5 shrink-0"
                        />
                    </button>
                </div>
            </TooltipProvider>
        </article>

        <!-- Bento 3：资产计数与快捷动作 -->
        <article class="flex min-w-0 flex-col justify-between gap-4 rounded-[26px] border bg-card p-5 shadow-sm sm:p-6 lg:col-span-3">
            <div class="grid grid-cols-2 gap-3">
                <div class="rounded-2xl bg-muted/35 p-3">
                    <span class="block text-[11px] text-muted-foreground">{{ t('skills.sharedSkillsTab') }}</span>
                    <strong class="mt-1 block text-2xl font-semibold tracking-tight tabular-nums">{{ sharedSkillCount }}</strong>
                </div>
                <div class="rounded-2xl bg-muted/35 p-3">
                    <span class="block text-[11px] text-muted-foreground">{{ t('skills.localSkillsTab') }}</span>
                    <strong class="mt-1 block text-2xl font-semibold tracking-tight tabular-nums">{{ localSkillCount }}</strong>
                </div>
            </div>

            <div class="grid gap-2">
                <Button
                    :size="36"
                    :disabled="busy"
                    class="w-full"
                    @click="emit('action')"
                >
                    <Icon :name="bootstrap.initialized ? 'askx-actions:upload' : 'askx-actions:adjust'" />
                    {{ bootstrap.initialized ? t('skills.addSkill') : t('skills.startSetup') }}
                </Button>
                <Button
                    :size="36"
                    variant="outline"
                    :disabled="busy"
                    class="w-full"
                    @click="emit('add-platform')"
                >
                    <Icon name="askx-actions:add-agent" />
                    {{ t('skills.addAgentPlatform') }}
                </Button>
            </div>
        </article>
    </section>
</template>
