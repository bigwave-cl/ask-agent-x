<script setup lang="ts">
import BusBridgeConversationHeader from './components/header/AgentHeader.vue'
import BusBridgeMessageList from './components/messages/AgentMessageList.vue'
import BusBridgeComposer from './components/composer/AgentPromptBar.vue'

/** Agent 容器只接收导航展示上下文。 */
const props = defineProps<{
    /** 当前会话标题。 */ title: string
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
    <CsBridgeDetailPanel aria-label="AskX Relay">
        <BusBridgeConversationHeader
            :title="title"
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
    </CsBridgeDetailPanel>
</template>
