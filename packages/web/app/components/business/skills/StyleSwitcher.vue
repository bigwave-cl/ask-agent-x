<script setup lang="ts">
import { onClickOutside, onKeyStroke } from '@vueuse/core'
import { SKILLS_UI_VARIANTS, type SkillsUiVariant } from '@/composables/useSkillsUiVariant'

/** 底部悬浮界面风格切换器属性。 */
interface Props {
    /** 当前激活的布局与美学版本。 */
    modelValue: SkillsUiVariant
}

const props = defineProps<Props>()
const emit = defineEmits<{
    /** 切换界面版本时触发。 */
    'update:modelValue': [value: SkillsUiVariant]
}>()

const { t } = useI18n()
const open = ref(false)
const container = ref<HTMLElement | null>(null)

const currentOption = computed(() =>
    SKILLS_UI_VARIANTS.find(entry => entry.id === props.modelValue) ?? SKILLS_UI_VARIANTS[0]!,
)

onClickOutside(container, () => {
    open.value = false
})

onKeyStroke('Escape', () => {
    if (open.value) open.value = false
})

/** 选择并应用指定风格版本，随后收起悬浮面板。 */
function chooseVariant(next: SkillsUiVariant): void {
    emit('update:modelValue', next)
    open.value = false
}
</script>

<template>
    <div class="pointer-events-none fixed inset-x-0 bottom-4 z-40 sm:bottom-5">
        <CsWorkspaceContent class="flex justify-start">
            <div
                ref="container"
                class="pointer-events-auto relative"
            >
                <Transition
                    enter-active-class="transition duration-200 ease-out"
                    enter-from-class="translate-y-2 scale-95 opacity-0"
                    enter-to-class="translate-y-0 scale-100 opacity-100"
                    leave-active-class="transition duration-150 ease-in"
                    leave-from-class="translate-y-0 scale-100 opacity-100"
                    leave-to-class="translate-y-2 scale-95 opacity-0"
                >
                    <div
                        v-if="open"
                        role="dialog"
                        :aria-label="t('skills.styleSwitcherTitle')"
                        class="absolute bottom-full left-0 mb-3 w-[min(21rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-ds-border-subtle-10 bg-popover/95 p-2 shadow-2xl backdrop-blur-xl"
                    >
                        <div class="flex items-center justify-between px-2.5 pb-2 pt-1.5">
                            <div class="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                                <Icon
                                    name="askx-objects:palette"
                                    class="size-3.5 text-primary"
                                    aria-hidden="true"
                                />
                                <span>{{ t('skills.styleSwitcherTitle') }}</span>
                            </div>
                            <span class="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">3 VERSIONS</span>
                        </div>

                        <div class="grid gap-1.5">
                            <button
                                v-for="option in SKILLS_UI_VARIANTS"
                                :key="option.id"
                                type="button"
                                class="group flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                :class="modelValue === option.id
                                    ? 'border-ds-border-brand-85 bg-ds-fill-brand-transparent-10 shadow-xs'
                                    : 'border-transparent bg-transparent hover:border-ds-border-subtle-10 hover:bg-muted/50'"
                                :data-testid="`skills-style-option-${option.id}`"
                                :aria-pressed="modelValue === option.id"
                                @click="chooseVariant(option.id)"
                            >
                                <!-- 对应版本空间结构的微型结构线框预览 -->
                                <span
                                    class="relative grid size-11 shrink-0 overflow-hidden rounded-lg border bg-background p-1.5 transition"
                                    :class="modelValue === option.id ? 'border-primary/60' : 'border-border'"
                                    aria-hidden="true"
                                >
                                    <span
                                        v-if="option.id === 'orbital'"
                                        class="grid h-full grid-cols-[1fr_1.3fr] gap-1"
                                    >
                                        <span class="rounded-[3px] bg-primary/25" />
                                        <span class="grid content-center justify-end gap-1">
                                            <span class="flex justify-end gap-0.5">
                                                <span class="size-1.5 rounded-full bg-primary" />
                                                <span class="size-1.5 rounded-full bg-primary/60" />
                                                <span class="size-1.5 rounded-full bg-muted-foreground/40" />
                                            </span>
                                            <span class="h-1.5 w-full rounded-full bg-muted" />
                                        </span>
                                    </span>
                                    <span
                                        v-else-if="option.id === 'editorial'"
                                        class="flex h-full flex-col justify-between py-0.5"
                                    >
                                        <span class="h-[1.5px] w-full bg-foreground/80" />
                                        <span class="grid grid-cols-2 gap-1">
                                            <span class="h-2.5 border-l-2 border-primary bg-muted/70" />
                                            <span class="h-2.5 border-l border-border bg-muted/40" />
                                        </span>
                                        <span class="h-px w-full bg-border" />
                                    </span>
                                    <span
                                        v-else
                                        class="grid h-full grid-cols-3 grid-rows-2 gap-1"
                                    >
                                        <span class="col-span-2 rounded-[3px] bg-primary/25" />
                                        <span class="row-span-2 rounded-[3px] bg-primary/65" />
                                        <span class="col-span-2 rounded-[3px] bg-muted" />
                                    </span>
                                </span>

                                <span class="min-w-0 flex-1">
                                    <span class="flex items-center gap-1.5">
                                        <strong class="truncate text-xs font-semibold text-foreground">{{ t(option.nameKey) }}</strong>
                                    </span>
                                    <span class="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-muted-foreground">
                                        {{ t(option.descKey) }}
                                    </span>
                                </span>

                                <span
                                    class="grid size-5 shrink-0 place-items-center rounded-full border transition"
                                    :class="modelValue === option.id
                                        ? 'border-primary bg-primary text-primary-foreground'
                                        : 'border-border text-transparent'"
                                >
                                    <Icon
                                        name="askx-status:check"
                                        class="size-3"
                                    />
                                </span>
                            </button>
                        </div>
                    </div>
                </Transition>

                <button
                    type="button"
                    class="inline-flex h-10 items-center gap-2 rounded-full border border-ds-border-subtle-10 bg-background/85 px-3.5 text-xs font-medium text-foreground shadow-lg backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-primary/45 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-11 sm:px-4"
                    :aria-expanded="open"
                    :aria-label="t('skills.styleSwitcherTitle')"
                    data-testid="skills-style-switcher-btn"
                    @click="open = !open"
                >
                    <span class="grid size-6 place-items-center rounded-full bg-ds-fill-brand-transparent-10 text-ds-text-brand">
                        <Icon
                            :name="currentOption.icon"
                            class="size-3.5"
                            aria-hidden="true"
                        />
                    </span>
                    <span class="hidden text-muted-foreground sm:inline">{{ t('skills.styleSwitcherShort') }}</span>
                    <span class="font-semibold">{{ t(currentOption.nameKey) }}</span>
                    <Icon
                        name="askx-navigation:chevron-down"
                        class="size-3.5 text-muted-foreground transition-transform duration-200"
                        :class="{ 'rotate-180': open }"
                        aria-hidden="true"
                    />
                </button>
            </div>
        </CsWorkspaceContent>
    </div>
</template>
