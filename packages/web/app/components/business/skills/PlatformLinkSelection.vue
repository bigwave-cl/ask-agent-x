<script setup lang="ts">
import type { SkillPlatformId, SkillPlatformStatus } from '@askx/module-skills/skill-types'
import { getSkillPlatformPresentation } from '@/lib/skillPlatformPresentation'

/** 统一接入端软链接入选择属性。 */
interface Props {
    /** AskX 统一 Skill 根目录。 */
    canonicalSkillsDir: string
    /** AskX 已注册的全部平台状态（内置 + 用户自定义）。 */
    platforms: SkillPlatformStatus[]
    /** 第一步选择的扫描来源平台，用于标记默认项。 */
    sourcePlatforms: SkillPlatformId[]
    /** 当前明确选择建立软链的平台。 */
    selected: SkillPlatformId[]
    /** 用户明确同意接管外部软链的平台。 */
    takeover: SkillPlatformId[]
    /** 是否正在保存或重新扫描。 */
    busy?: boolean
}

const props = withDefaults(defineProps<Props>(), { busy: false })
const emit = defineEmits<{
    /** 更新软链接入平台。 */
    'update:selected': [value: SkillPlatformId[]]
    /** 更新外部软链接管授权。 */
    'update:takeover': [value: SkillPlatformId[]]
}>()
const { t } = useI18n()

/** 切换一个平台的软链接入选择。 */
function togglePlatform(platform: SkillPlatformStatus): void {
    if (!platform.linkSupported) return
    const removing = props.selected.includes(platform.id)
    emit('update:selected', removing ? props.selected.filter(entry => entry !== platform.id) : [...props.selected, platform.id])
    if (removing && props.takeover.includes(platform.id)) emit('update:takeover', props.takeover.filter(entry => entry !== platform.id))
}

/** 切换外部软链的接管授权。 */
function toggleTakeover(platform: SkillPlatformStatus): void {
    emit('update:takeover', props.takeover.includes(platform.id)
        ? props.takeover.filter(entry => entry !== platform.id)
        : [...props.takeover, platform.id])
}

/** 根据已知平台目录推断外部软链的可能来源。 */
function suspectedOwner(platform: SkillPlatformStatus): string {
    const owner = props.platforms.find(entry => entry.id !== platform.id && entry.skillsDir === platform.linkTarget)
    return owner ? getSkillPlatformPresentation(owner.id, owner.name).name : t('skills.externalLinkOwnerUnknown')
}
</script>

<template>
    <section class="relative overflow-hidden rounded-[28px] border bg-card p-5 shadow-sm sm:p-8">
        <div class="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-primary/10 to-transparent" />
        <div class="relative flex flex-wrap items-end justify-between gap-3">
            <div class="max-w-3xl">
                <Badge
                    variant="secondary"
                    class="mb-4 gap-1.5"
                >
                    <Icon
                        name="askx-status:lock"
                        class="size-3.5"
                    />{{ t('skills.linkOptional') }}
                </Badge>
                <h2 class="text-2xl font-semibold tracking-[-0.03em] sm:text-3xl">
                    {{ t('skills.linkSelectionTitle') }}
                </h2>
                <p class="mt-2 text-sm leading-6 text-muted-foreground">
                    {{ t('skills.linkSelectionDescription') }}
                </p>
            </div>
            <span class="font-mono text-xs text-muted-foreground">{{ t('skills.linkSelectedCount', { platformCount: selected.length }) }}</span>
        </div>

        <ScrollArea class="relative mt-7 max-h-[28rem] rounded-2xl border bg-background/75">
            <div>
                <button
                    v-for="platform in platforms"
                    :key="platform.id"
                    type="button"
                    class="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 border-b px-4 py-4 text-left transition-colors last:border-b-0 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/40 sm:px-5"
                    :class="[
                        selected.includes(platform.id) ? 'bg-ds-fill-brand-transparent-5' : 'bg-muted/10',
                        platform.linkSupported ? 'hover:bg-muted/40' : 'cursor-not-allowed opacity-50',
                    ]"
                    :disabled="!platform.linkSupported || busy"
                    :aria-pressed="selected.includes(platform.id)"
                    @click="togglePlatform(platform)"
                >
                    <span class="grid size-11 shrink-0 place-items-center rounded-xl border bg-card text-foreground shadow-sm"><Icon
                        :name="getSkillPlatformPresentation(platform.id, platform.name).icon"
                        class="size-5.5"
                        aria-hidden="true"
                    /></span>
                    <span class="min-w-0">
                        <span class="flex items-center gap-2">
                            <strong class="block truncate text-sm text-foreground sm:text-base">{{ getSkillPlatformPresentation(platform.id, platform.name).name }}</strong>
                            <Badge
                                variant="outline"
                                class="shrink-0 px-1.5 py-0 text-[10px]"
                            >
                                {{ t(platform.source === 'user' ? 'skills.sourceCustom' : 'skills.sourceBuiltin') }}
                            </Badge>
                        </span>
                        <span class="mt-1 block truncate font-mono text-[10px] text-muted-foreground sm:text-[11px]">{{ platform.skillsDir }}</span>
                        <span class="mt-1.5 block text-xs text-muted-foreground">
                            {{ !platform.linkSupported
                                ? t('skills.linkSelectionItemBlocked')
                                : sourcePlatforms.includes(platform.id)
                                    ? t('skills.linkSelectionItemSource')
                                    : t('skills.linkSelectionItemAdditional') }}
                        </span>
                    </span>
                    <span
                        class="grid size-7 shrink-0 place-items-center rounded-full border transition"
                        :class="selected.includes(platform.id) ? 'border-primary bg-primary text-ds-text-white' : 'bg-card text-muted-foreground'"
                    >
                        <Icon
                            name="askx-status:check"
                            :class="['size-3.5', { 'text-transparent': !selected.includes(platform.id) }]"
                        />
                    </span>
                </button>
                <div
                    v-for="platform in platforms.filter(entry => selected.includes(entry.id) && entry.skillsPathKind === 'symlink' && entry.linkTarget)"
                    :key="`${platform.id}-external-link`"
                    class="border-b border-warning/20 bg-warning/5 px-4 py-4 last:border-b-0 sm:px-5"
                >
                    <div class="flex items-start gap-3">
                        <Icon
                            name="askx-status:warning"
                            class="mt-0.5 size-4 shrink-0 text-warning"
                        />
                        <div class="min-w-0 flex-1">
                            <strong class="text-sm">{{ t('skills.externalLinkConflictTitle', { platform: getSkillPlatformPresentation(platform.id, platform.name).name }) }}</strong>
                            <p class="mt-1 text-xs leading-5 text-muted-foreground">
                                {{ t('skills.externalLinkConflictDescription') }}
                            </p>
                            <dl class="mt-3 grid gap-1.5 text-xs sm:grid-cols-[7rem_minmax(0,1fr)]">
                                <dt class="text-muted-foreground">
                                    {{ t('skills.externalLinkPath') }}
                                </dt><dd><code class="break-all">{{ platform.skillsDir }}</code></dd>
                                <dt class="text-muted-foreground">
                                    {{ t('skills.externalLinkCurrentTarget') }}
                                </dt><dd><code class="break-all">{{ platform.linkTarget }}</code></dd>
                                <dt class="text-muted-foreground">
                                    {{ t('skills.externalLinkOwner') }}
                                </dt><dd>{{ suspectedOwner(platform) }}</dd>
                                <dt class="text-muted-foreground">
                                    {{ t('skills.externalLinkNewTarget') }}
                                </dt><dd><code class="break-all">{{ canonicalSkillsDir }}</code></dd>
                            </dl>
                            <Button
                                class="mt-3"
                                :variant="takeover.includes(platform.id) ? 'destructive' : 'outline'"
                                :size="36"
                                @click="toggleTakeover(platform)"
                            >
                                {{ takeover.includes(platform.id) ? t('skills.externalLinkTakeoverSelected') : t('skills.externalLinkKeepExisting') }}
                            </Button>
                        </div>
                    </div>
                </div>
            </div>
        </ScrollArea>
    </section>
</template>
