<script setup lang="ts">
import Skeleton from '@/components/ui/skeleton/Skeleton.vue'
</script>

<template>
    <div
        aria-hidden="true"
        class="flex flex-col gap-6 motion-safe:animate-pulse **:data-[slot=skeleton]:animate-none"
    >
        <div class="flex flex-col items-end gap-2">
            <div class="flex items-center gap-2">
                <Skeleton class="h-6 w-16 rounded-full bg-foreground/16" />
                <Skeleton class="size-7 rounded-full bg-foreground/16" />
            </div>
            <Skeleton class="h-12 w-44 max-w-[85%] rounded-[22px] rounded-tr-md bg-foreground/20" />
        </div>
        <div class="flex flex-col gap-2.5 px-1">
            <Skeleton class="h-3.5 w-4/5 max-w-md rounded-full bg-foreground/16" />
            <Skeleton class="h-3.5 w-3/5 max-w-sm rounded-full bg-foreground/12" />
            <Skeleton class="h-3.5 w-2/5 max-w-52 rounded-full bg-foreground/12" />
        </div>
        <div class="flex flex-col items-end gap-2">
            <div class="flex items-center gap-2">
                <Skeleton class="h-6 w-12 rounded-full bg-foreground/16" />
                <Skeleton class="size-7 rounded-full bg-foreground/16" />
            </div>
            <Skeleton class="h-12 w-32 max-w-[85%] rounded-[22px] rounded-tr-md bg-foreground/20" />
        </div>
        <div class="flex flex-col gap-2.5 px-1">
            <Skeleton class="h-3.5 w-2/3 max-w-sm rounded-full bg-foreground/16" />
            <Skeleton class="h-3.5 w-1/3 max-w-48 rounded-full bg-foreground/12" />
        </div>
    </div>
</template>
