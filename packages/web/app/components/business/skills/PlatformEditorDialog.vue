<script setup lang="ts">
import type { PlatformMutationPlan, UpsertUserPlatformInput } from '@askx/module-skills/platform-config-manager'
import type { SkillPlatformId, SkillPlatformStatus } from '@askx/module-skills/skill-types'
import Tabs from '@/components/ui/tabs/Tabs.vue'
import TabsList from '@/components/ui/tabs/TabsList.vue'
import TabsTrigger from '@/components/ui/tabs/TabsTrigger.vue'
import type { PlatformImportDraftEntry } from '@/composables/useSkillsOnboarding'

/** 平台编辑与注册弹窗属性。 */
interface Props {
    /** 弹窗是否打开。 */
    open: boolean
    /** 待编辑或覆盖的平台；null 表示新增自定义 Agent 平台。 */
    platform: SkillPlatformStatus | null
    /** 后端生成的平台变更确认计划。 */
    plan: PlatformMutationPlan | null
    /** 该平台当前是否存在受管软链绑定（禁止修改路径或删除配置）。 */
    hasActiveBinding?: boolean
    /** 是否有后台请求正在执行。 */
    busy?: boolean
    /** 是否正在等待本机目录选择器返回。 */
    pickingDirectory?: boolean
    /** 外部请求选择本地目录的回调。 */
    pickDirectory: () => Promise<string | null>
}

const props = withDefaults(defineProps<Props>(), {
    hasActiveBinding: false,
    busy: false,
    pickingDirectory: false,
})
const emit = defineEmits<{
    /** 同步弹窗开关状态。 */
    'update:open': [value: boolean]
    /** 请求生成新增或编辑/覆盖计划。 */
    'prepare-upsert': [input: UpsertUserPlatformInput]
    /** 请求生成移除或恢复内置默认路径计划。 */
    'prepare-remove': [platformId: SkillPlatformId, action: 'remove' | 'reset-override']
    /** 请求生成批量 JSON 导入计划。 */
    'prepare-import': [entries: PlatformImportDraftEntry[]]
    /** 清空待确认计划以返回编辑表单。 */
    'clear-plan': []
    /** 确认应用当前计划。 */
    confirm: []
}>()

const { t } = useI18n()
const toast = useToast()

type EditorTab = 'single' | 'import'
const editorTab = ref<EditorTab>('single')
const nameDraft = ref('')
const idDraft = ref('')
const skillsDirDraft = ref('')
const layoutDraft = ref<'auto-root-or-children' | 'flat-with-local-subdir' | 'single-skill-root'>('auto-root-or-children')
const importJsonDraft = ref('')

const isEditing = computed(() => Boolean(props.platform))
const isBuiltinOverride = computed(() => props.platform?.source === 'builtin')
const isUserPlatform = computed(() => props.platform?.source === 'user')

const title = computed(() => {
    if (props.plan) return t('skills.platformPlanConfirmTitle')
    if (isBuiltinOverride.value) return t('skills.overrideBuiltinPlatformTitle', { name: props.platform?.name ?? '' })
    if (isUserPlatform.value) return t('skills.editUserPlatformTitle', { name: props.platform?.name ?? '' })
    return t('skills.addAgentPlatformTitle')
})

const description = computed(() => {
    if (props.plan) return t('skills.platformPlanConfirmDescription')
    if (isBuiltinOverride.value) return t('skills.overrideBuiltinPlatformDescription')
    if (isUserPlatform.value) return t('skills.editUserPlatformDescription')
    return t('skills.addAgentPlatformDescription')
})

const layoutOptions = computed(() => [
    { value: 'auto-root-or-children' as const, label: t('skills.layoutAuto') },
    { value: 'flat-with-local-subdir' as const, label: t('skills.layoutFlat') },
    { value: 'single-skill-root' as const, label: t('skills.layoutSingle') },
])

watch([() => props.open, () => props.platform], ([open, platform]) => {
    if (!open) return
    editorTab.value = 'single'
    nameDraft.value = platform?.name ?? ''
    idDraft.value = platform?.id ?? ''
    skillsDirDraft.value = platform?.skillsDir ?? ''
    layoutDraft.value = platform?.layout ?? 'auto-root-or-children'
    importJsonDraft.value = ''
}, { immediate: true })

/** 调起本地目录选择器并回填 Skills 根目录。 */
async function handlePickFolder(): Promise<void> {
    const picked = await props.pickDirectory()
    if (!picked) return
    skillsDirDraft.value = picked
    if (!nameDraft.value.trim()) {
        nameDraft.value = picked.split(/[\\/]/).filter(Boolean).pop() ?? ''
    }
}

/** 提交单平台表单生成变更计划。 */
function submitSingle(): void {
    const trimmedName = nameDraft.value.trim()
    const trimmedDir = skillsDirDraft.value.trim()
    if (!trimmedName || !trimmedDir) return
    const trimmedId = idDraft.value.trim()
    emit('prepare-upsert', {
        ...(props.platform ? { id: props.platform.id } : trimmedId ? { id: trimmedId } : {}),
        name: trimmedName,
        skillsDir: trimmedDir,
        layout: layoutDraft.value,
    })
}

/** 解析并提交 JSON 批量导入计划。 */
function submitImport(): void {
    try {
        const parsed: unknown = JSON.parse(importJsonDraft.value)
        const list = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object' && Array.isArray((parsed as { platforms?: unknown }).platforms)
                ? (parsed as { platforms: unknown[] }).platforms
                : null
        if (!list?.length) {
            toast.error(t('skills.platformImportInvalidJson'))
            return
        }
        const entries: PlatformImportDraftEntry[] = list.map(item => {
            const candidate = item as Record<string, unknown>
            const id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : undefined
            const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
            const skillsDir = typeof candidate.skillsDir === 'string' ? candidate.skillsDir.trim() : ''
            const layout = candidate.layout === 'flat-with-local-subdir' || candidate.layout === 'single-skill-root' || candidate.layout === 'auto-root-or-children'
                ? candidate.layout
                : undefined
            if (!name || !skillsDir) throw new Error(t('skills.platformImportInvalidJson'))
            return {
                ...(id ? { id } : {}),
                name,
                skillsDir,
                ...(layout ? { layout } : {}),
            }
        })
        emit('prepare-import', entries)
    }
    catch (error) {
        toast.error(error instanceof Error ? error.message : t('skills.platformImportInvalidJson'))
    }
}
</script>

<template>
    <CsResponsiveOverlayDialogDrawer
        :open="open"
        :title="title"
        :description="description"
        :dismissible="!busy"
        :close-disabled="busy"
        :close-label="t('common.cancel')"
        :dialog="{ content: { class: 'sm:max-w-xl' } }"
        :drawer="{ root: { handleOnly: true }, content: { class: '[&>div:first-child]:hidden' } }"
        @update:open="emit('update:open', $event)"
    >
        <template #trigger>
            <button
                type="button"
                tabindex="-1"
                aria-hidden="true"
                class="sr-only"
            >
                {{ title }}
            </button>
        </template>

        <div
            v-if="plan"
            class="grid gap-4"
        >
            <div class="rounded-2xl border bg-muted/20 p-4">
                <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{{ t('skills.planHash') }}</span>
                    <code class="font-mono">{{ plan.hash.slice(0, 16) }}…</code>
                </div>
            </div>

            <ScrollArea class="max-h-72 rounded-2xl border">
                <ul class="grid divide-y">
                    <li
                        v-for="change in plan.changes"
                        :key="change.id"
                        class="grid gap-1.5 p-4"
                    >
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex min-w-0 items-center gap-2">
                                <span class="grid size-8 shrink-0 place-items-center rounded-lg border bg-card">
                                    <Icon
                                        name="askx-objects:agent"
                                        class="size-4"
                                        aria-hidden="true"
                                    />
                                </span>
                                <strong class="truncate text-sm">{{ change.name }}</strong>
                                <Badge variant="secondary">
                                    {{ change.id }}
                                </Badge>
                            </div>
                            <Badge variant="outline">
                                {{ t('skills.discoveredSkillsCount', { count: change.discoveredSkillCount }) }}
                            </Badge>
                        </div>
                        <code class="break-all font-mono text-[11px] text-muted-foreground">{{ change.skillsDir }}</code>
                    </li>
                </ul>
            </ScrollArea>
        </div>

        <div
            v-else
            class="grid gap-4"
        >
            <Tabs
                v-if="!isEditing"
                v-model="editorTab"
            >
                <TabsList
                    variant="segment"
                    size="36"
                    shape="regular"
                >
                    <TabsTrigger value="single">
                        <Icon name="askx-actions:add-agent" />{{ t('skills.platformEditorManualTab') }}
                    </TabsTrigger>
                    <TabsTrigger value="import">
                        <Icon name="askx-objects:file-json" />{{ t('skills.platformEditorImportTab') }}
                    </TabsTrigger>
                </TabsList>
            </Tabs>

            <div
                v-if="editorTab === 'single' || isEditing"
                class="grid gap-4"
            >
                <div class="grid gap-1.5">
                    <label
                        for="platform-name-input"
                        class="text-xs font-medium"
                    >{{ t('skills.platformNameLabel') }}</label>
                    <Input
                        id="platform-name-input"
                        v-model="nameDraft"
                        :placeholder="t('skills.platformNamePlaceholder')"
                        :disabled="busy"
                    />
                </div>

                <div class="grid gap-1.5">
                    <label
                        for="platform-dir-input"
                        class="text-xs font-medium"
                    >{{ t('skills.platformDirLabel') }}</label>
                    <div class="flex gap-2">
                        <Input
                            id="platform-dir-input"
                            v-model="skillsDirDraft"
                            class="font-mono text-xs"
                            :placeholder="t('skills.platformDirPlaceholder')"
                            :disabled="busy || hasActiveBinding"
                        />
                        <Button
                            type="button"
                            variant="outline"
                            :size="40"
                            :disabled="busy || pickingDirectory || hasActiveBinding"
                            @click="handlePickFolder"
                        >
                            <Icon
                                name="askx-objects:folder-open"
                                class="size-4"
                            />{{ pickingDirectory ? t('skills.choosingFolders') : t('skills.chooseFolders') }}
                        </Button>
                    </div>
                    <p
                        v-if="hasActiveBinding"
                        class="text-xs text-warning"
                    >
                        {{ t('skills.platformActiveBindingLockHint') }}
                    </p>
                </div>

                <div class="grid gap-4 sm:grid-cols-2">
                    <div class="grid gap-1.5">
                        <label
                            for="platform-id-input"
                            class="text-xs font-medium"
                        >{{ t('skills.platformIdLabel') }}</label>
                        <Input
                            id="platform-id-input"
                            v-model="idDraft"
                            class="font-mono text-xs"
                            :placeholder="t('skills.platformIdPlaceholder')"
                            :disabled="busy || isEditing"
                        />
                    </div>
                    <div class="grid gap-1.5">
                        <label
                            for="platform-layout-select"
                            class="text-xs font-medium"
                        >{{ t('skills.platformLayoutLabel') }}</label>
                        <select
                            id="platform-layout-select"
                            v-model="layoutDraft"
                            :disabled="busy"
                            class="h-10 rounded-md border bg-background px-3 text-xs shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            <option
                                v-for="option in layoutOptions"
                                :key="option.value"
                                :value="option.value"
                            >
                                {{ option.label }}
                            </option>
                        </select>
                    </div>
                </div>

                <div
                    v-if="isUserPlatform || platform?.overridden"
                    class="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-destructive/25 bg-destructive/5 p-3"
                >
                    <span class="text-xs text-muted-foreground">
                        {{ isUserPlatform ? t('skills.removeUserPlatformHint') : t('skills.resetBuiltinOverrideHint') }}
                    </span>
                    <Button
                        type="button"
                        variant="destructive"
                        :size="36"
                        :disabled="busy || hasActiveBinding"
                        @click="emit('prepare-remove', platform!.id, isUserPlatform ? 'remove' : 'reset-override')"
                    >
                        <Icon :name="isUserPlatform ? 'askx-actions:delete' : 'askx-actions:undo'" />
                        {{ isUserPlatform ? t('skills.removeUserPlatform') : t('skills.resetBuiltinOverride') }}
                    </Button>
                </div>
            </div>

            <div
                v-else
                class="grid gap-2"
            >
                <label
                    for="platform-import-json"
                    class="text-xs font-medium"
                >{{ t('skills.platformImportJsonLabel') }}</label>
                <textarea
                    id="platform-import-json"
                    v-model="importJsonDraft"
                    rows="7"
                    class="w-full rounded-xl border bg-background p-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    placeholder="[{&quot;name&quot;: &quot;Team Agent&quot;, &quot;skillsDir&quot;: &quot;~/team-agent/skills&quot;}]"
                    :disabled="busy"
                />
                <p class="text-xs text-muted-foreground">
                    {{ t('skills.platformImportJsonHint') }}
                </p>
            </div>
        </div>

        <template #footer>
            <template v-if="plan">
                <Button
                    variant="ghost"
                    :disabled="busy"
                    @click="emit('clear-plan')"
                >
                    {{ t('skills.back') }}
                </Button>
                <Button
                    :variant="plan.action === 'remove' ? 'destructive' : 'default'"
                    :disabled="busy"
                    @click="emit('confirm')"
                >
                    <Icon name="askx-status:check" />
                    {{ busy ? t('skills.applying') : t('skills.confirmPlatformMutation') }}
                </Button>
            </template>
            <template v-else>
                <Button
                    variant="ghost"
                    :disabled="busy"
                    @click="emit('update:open', false)"
                >
                    {{ t('common.cancel') }}
                </Button>
                <Button
                    v-if="editorTab === 'single' || isEditing"
                    :disabled="busy || !nameDraft.trim() || !skillsDirDraft.trim()"
                    @click="submitSingle"
                >
                    <Icon name="askx-actions:confirm" />
                    {{ t('skills.previewPlatformChange') }}
                </Button>
                <Button
                    v-else
                    :disabled="busy || !importJsonDraft.trim()"
                    @click="submitImport"
                >
                    <Icon name="askx-actions:confirm" />
                    {{ t('skills.previewPlatformChange') }}
                </Button>
            </template>
        </template>
    </CsResponsiveOverlayDialogDrawer>
</template>
