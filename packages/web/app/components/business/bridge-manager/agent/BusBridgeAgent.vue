<script setup lang="ts">
import BusBridgeConversationHeader from './components/header/AgentHeader.vue'
import BusBridgeMessageList from './components/messages/AgentMessageList.vue'
import BusBridgeComposer from './components/composer/AgentPromptBar.vue'

/** Agent 容器只接收导航展示上下文。 */
const props = defineProps<{
    /** 当前会话标题。 */ title: string
    /** 群组展示名称。 */ groupName?: string
    /** 当前绑定是否只读。 */ readOnly: boolean
    /** 将标题提交给目录 owner。 */ rename: (name: string) => Promise<boolean>
}>()
/** 设置动作由导航处理。 */
const emit = defineEmits<{ settings: [] }>()
/** 新建会话后的焦点入口。 */
const composer = ref<{ focus: () => void } | null>(null)
defineExpose({ focus: () => composer.value?.focus() })
</script>

<template>
    <section
        class="flex min-h-0 min-w-0 flex-col overflow-hidden bg-card/95 supports-backdrop-filter:bg-card/80 supports-backdrop-filter:backdrop-blur-xs [@media(prefers-reduced-transparency:reduce)]:bg-card! [@media(prefers-reduced-transparency:reduce)]:backdrop-filter-none! lg:rounded-[20px] lg:border lg:border-border/60 lg:shadow-sm"
        aria-label="AskX Relay"
    >
        <BusBridgeConversationHeader
            :title="title"
            :group-name="groupName"
            :rename="props.rename"
        />
        <BusBridgeMessageList />
        <BusBridgeComposer
            ref="composer"
            :read-only="readOnly"
            @settings="emit('settings')"
        >
            <template
                v-if="$slots['composer-context']"
                #context
            >
                <slot name="composer-context" />
            </template>
        </BusBridgeComposer>
    </section>
</template>
