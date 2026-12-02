<script setup lang="ts">
import Skeleton from '@/components/ui/skeleton/Skeleton.vue'

/** 目录加载状态使用工作台语言。 */
const { t } = useI18n()

/** 用长短不同的目录项模拟展开和收起的真实节奏。 */
const groups = [
    { width: 'w-28', projects: [{ width: 'w-20', threads: ['w-32', 'w-24'] }, { width: 'w-24', threads: [] }] },
    { width: 'w-20', projects: [{ width: 'w-16', threads: ['w-28'] }] },
    { width: 'w-24', projects: [] },
]
</script>

<template>
    <div class="min-h-0 flex-1 overflow-hidden px-2 py-3">
        <span
            class="sr-only"
            role="status"
        >{{ t('bridge.loading') }}</span>
        <div
            class="space-y-3 motion-safe:animate-pulse"
            aria-hidden="true"
        >
            <div
                v-for="group in groups"
                :key="group.width"
            >
                <div class="flex h-9 items-center gap-2 px-2">
                    <Skeleton class="size-4 shrink-0 animate-none rounded-[5px] bg-foreground/20" />
                    <Skeleton
                        class="h-3 min-w-0 animate-none rounded-full bg-foreground/20"
                        :class="group.width"
                    />
                </div>
                <div
                    v-if="group.projects.length"
                    class="ml-3 space-y-1 border-l border-foreground/12 pt-1 pl-2"
                >
                    <div
                        v-for="project in group.projects"
                        :key="project.width"
                    >
                        <div class="flex h-9 items-center gap-2 px-2">
                            <Skeleton class="h-3 w-4 shrink-0 animate-none rounded-sm bg-foreground/16" />
                            <Skeleton
                                class="h-2.5 min-w-0 animate-none rounded-full bg-foreground/16"
                                :class="project.width"
                            />
                        </div>
                        <div
                            v-if="project.threads.length"
                            class="ml-2 space-y-0.5 border-l border-foreground/10 pt-1 pl-2"
                        >
                            <div
                                v-for="thread in project.threads"
                                :key="thread"
                                class="flex h-9 items-center gap-2 px-2"
                            >
                                <Skeleton class="size-3.5 shrink-0 animate-none rounded-full bg-foreground/12" />
                                <Skeleton
                                    class="h-2.5 min-w-0 animate-none rounded-full bg-foreground/12"
                                    :class="thread"
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
