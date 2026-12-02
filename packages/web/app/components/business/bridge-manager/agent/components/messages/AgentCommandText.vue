<script setup lang="ts">
import { useCodeHighlight } from '@/composables/useCodeHighlight'

/** 命令原文通过现有 Worker 异步高亮。 */
const props = defineProps<{
    /** 要展示的命令。 */
    command: string
}>()
/** 高亮解析完成前使用相同的纯文本分段。 */
const { result, status } = useCodeHighlight({
    source: () => props.command,
    language: 'bash',
    priority: 'visible-preview',
    debounceMs: 0,
})
</script>

<template>
    <code
        class="hljs min-w-0"
        :data-highlight-status="status"
    ><span
        v-for="(segment, index) in result.segments"
        :key="index"
        :class="segment.scopes"
    >{{ segment.value }}</span></code>
</template>
