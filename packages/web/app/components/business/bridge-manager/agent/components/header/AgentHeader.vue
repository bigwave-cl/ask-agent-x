<script setup lang="ts">
import Input from '@/components/ui/input/Input.vue'
import { useProvidedAgentCore } from '../../core/useAgentCore'

/** 标题来自目录 owner，编辑只提交用户意图。 */
const props = defineProps<{
    /** 当前会话标题。 */ title: string
    /** 移动端展示的所属群组与项目上下文。 */ subtitle?: string
    /** 提交新的会话名称。 */ rename: (name: string) => Promise<boolean>
}>()
/** 当前会话身份由 Core 提供。 */
const { threadId } = useProvidedAgentCore()
/** 内部仅保留编辑草稿与请求状态。 */
const editing = ref(false)
const saving = ref(false)
const composing = ref(false)
const value = ref('')
const field = ref<InstanceType<typeof Input> | null>(null)
/** 输入生命周期。 */
let generation = 0
/** 翻译入口。 */
const { t } = useI18n()
/** 开始编辑时捕获当前标题。 */
function edit() { value.value = props.title; editing.value = true; void nextTick(() => { const element = field.value?.$el as HTMLInputElement | undefined; element?.focus(); element?.select() }) }
/** Escape 退出本次编辑，输入法处理中的按键交给输入法。 */
function cancel(event: KeyboardEvent) {
    if (event.isComposing || composing.value || saving.value) return
    event.preventDefault()
    editing.value = false
}
/** 只有同一会话仍有效时才结束编辑状态。 */
async function save() {
    if (!editing.value || saving.value || composing.value) return
    const name = value.value.trim()
    if (!name || name === props.title) { editing.value = false; return }
    const current = generation
    saving.value = true
    try { if (await props.rename(name) && current === generation) editing.value = false }
    finally { if (current === generation) saving.value = false }
}
watch(threadId, () => { generation++; editing.value = false; saving.value = false })
onBeforeUnmount(() => { generation++ })
</script>

<template>
    <header class="flex min-h-[52px] shrink-0 items-center gap-2 border-b border-dashed border-bridge-border/90 px-3 pt-[env(safe-area-inset-top)] sm:px-6 lg:h-14 lg:pt-0">
        <slot name="leading" />
        <div class="min-w-0 flex-1">
            <form
                v-if="editing"
                class="max-w-lg"
                @submit.prevent="save"
            >
                <Input
                    ref="field"
                    v-model="value"
                    :maxlength="256"
                    class="block h-8 border-0 p-0 text-sm/5 font-semibold text-bridge-ink md:text-sm/5"
                    :aria-label="t('bridge.displayName')"
                    :disabled="saving"
                    @compositionstart="composing = true"
                    @compositionend="composing = false"
                    @keydown.esc="cancel"
                    @blur="save"
                />
            </form>
            <div
                v-else
                class="min-w-0"
            >
                <h1 class="text-sm/5 font-semibold text-bridge-ink">
                    <button
                        v-if="threadId"
                        type="button"
                        class="block max-w-full truncate text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        :aria-label="`${t('bridge.rename')} · ${title}`"
                        @click="edit"
                    >
                        {{ title }}
                    </button>
                    <span
                        v-else
                        class="block truncate"
                    >{{ t('bridge.newSession') }}</span>
                </h1>
                <p
                    v-if="subtitle"
                    class="truncate text-[11px] leading-4 text-bridge-muted lg:hidden"
                >
                    {{ subtitle }}
                </p>
            </div>
        </div>
        <slot name="trailing" />
    </header>
</template>
