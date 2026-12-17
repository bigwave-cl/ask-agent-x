<script setup lang="ts">
import type { SkillPlatformId, SkillPlatformStatus } from '@askx/module-skills/skill-types'
import { getSkillPlatformPresentation } from '@/lib/skillPlatformPresentation'

/** 平台选择组件属性。 */
interface Props {
    /** 全部已注册 Agent 平台的预检测状态（内置 + 用户自定义）。 */
    platforms: SkillPlatformStatus[]
    /** 当前选择的平台标识列表。 */
    selected: SkillPlatformId[]
    /** 是否正在保存或扫描。 */
    busy?: boolean
}

const props = withDefaults(defineProps<Props>(), { busy: false })
const emit = defineEmits<{
    /** 更新平台选择。 */
    'update:selected': [value: SkillPlatformId[]]
    /** 打开添加自定义 Agent 平台弹层。 */
    'add-platform': []
    /** 打开编辑指定平台配置弹层。 */
    'edit-platform': [platform: SkillPlatformStatus]
}>()
const { t } = useI18n()

/** 切换一个平台选择。 */
function togglePlatform(platform: SkillPlatformId): void {
    const next = props.selected.includes(platform)
        ? props.selected.filter(entry => entry !== platform)
        : [...props.selected, platform]
    emit('update:selected', next)
}

/** 返回平台来源标记文案。 */
function sourceBadge(platform: SkillPlatformStatus): string {
    if (platform.overridden) return t('skills.sourceOverridden')
    return t(platform.source === 'user' ? 'skills.sourceCustom' : 'skills.sourceBuiltin')
}
</script>

<template>
    <section class="relative overflow-hidden rounded-[28px] border bg-card p-5 shadow-sm sm:p-8">
        <div class="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-primary/10 to-transparent" />
        <div class="relative flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div class="max-w-2xl">
                <Badge
                    variant="secondary"
                    class="mb-4 gap-1.5"
                >
                    <Icon
                        name="askx-objects:agent"
                        class="size-3.5"
                    />{{ t('skills.safeRead') }}
                </Badge>
                <h2 class="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
                    {{ t('skills.platformTitle') }}
                </h2>
                <p class="mt-2 text-sm leading-6 text-muted-foreground">
                    {{ t('skills.platformDescription') }}
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-3">
                <span class="font-mono text-xs text-muted-foreground">{{ t('skills.selectedCount', { count: selected.length }) }}</span>
                <Button
                    type="button"
                    variant="outline"
                    :size="36"
                    :disabled="busy"
                    @click="emit('add-platform')"
                >
                    <Icon name="askx-actions:add-agent" />
                    {{ t('skills.addAgentPlatform') }}
                </Button>
            </div>
        </div>

        <ScrollArea class="relative mt-7 max-h-[28rem] rounded-2xl border bg-background/75 p-2.5">
            <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                <div
                    v-for="platform in platforms"
                    :key="platform.id"
                    class="group relative flex min-w-0 items-center gap-2 rounded-xl border transition-colors"
                    :class="selected.includes(platform.id)
                        ? 'border-ds-border-brand-85 bg-ds-fill-brand-transparent-5'
                        : 'border-border/80 bg-card/70 text-muted-foreground hover:border-border'"
                >
                    <button
                        type="button"
                        class="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-3 text-left transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/40"
                        :aria-pressed="selected.includes(platform.id)"
                        @click="togglePlatform(platform.id)"
                    >
                        <span class="grid size-10 shrink-0 place-items-center rounded-xl border bg-background text-foreground shadow-xs"><Icon
                            :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                            class="size-5"
                            aria-hidden="true"
                        /></span>
                        <span class="min-w-0">
                            <span class="flex items-center gap-1.5">
                                <strong class="block truncate text-sm text-foreground">{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                                <Badge
                                    variant="outline"
                                    class="shrink-0 px-1.5 py-0 text-[10px]"
                                >
                                    {{ sourceBadge(platform) }}
                                </Badge>
                            </span>
                            <span class="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">{{ platform.skillsDir }}</span>
                            <span class="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
                                <span class="flex min-w-0 items-center gap-1.5"><i
                                    class="size-1.5 shrink-0 rounded-full"
                                    :class="platform.installed ? 'bg-success' : 'bg-muted-foreground/40'"
                                /><span class="truncate">{{ platform.installed ? t('skills.installed') : t('skills.unavailable') }}</span></span>
                                <span class="flex min-w-0 items-center gap-1.5"><i
                                    class="size-1.5 shrink-0 rounded-full"
                                    :class="platform.skillsDirExists ? 'bg-success' : 'bg-muted-foreground/40'"
                                /><span class="truncate">{{ platform.skillsDirExists ? t('skills.directoryReady') : t('skills.directoryMissing') }}</span></span>
                                <span class="flex min-w-0 items-center gap-1.5"><i
                                    class="size-1.5 shrink-0 rounded-full"
                                    :class="platform.linkSupported ? 'bg-primary' : 'bg-warning'"
                                /><span class="truncate">{{ platform.linkSupported ? t('skills.linkReady') : t('skills.linkBlocked') }}</span></span>
                            </span>
                        </span>
                        <span
                            class="grid size-6 shrink-0 place-items-center rounded-full border transition"
                            :class="selected.includes(platform.id) ? 'border-primary bg-primary text-ds-text-white' : 'bg-card text-transparent'"
                        >
                            <Icon
                                name="askx-status:check"
                                class="size-3"
                            />
                        </span>
                    </button>
                    <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        class="mr-2 shrink-0"
                        :disabled="busy"
                        :aria-label="t('skills.editAgentPlatform')"
                        @click.stop="emit('edit-platform', platform)"
                    >
                        <Icon
                            name="askx-actions:edit"
                            class="size-3.5"
                        />
                    </Button>
                </div>
            </div>
        </ScrollArea>
    </section>
</template>
