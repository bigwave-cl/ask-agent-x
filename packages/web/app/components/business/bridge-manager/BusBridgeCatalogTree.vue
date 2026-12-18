<script setup lang="ts">
import type Sortable from 'sortablejs'
import type { DeepReadonly } from 'vue'
import { CollapsibleRoot, CollapsibleTrigger, CollapsibleContent } from 'reka-ui'
import BusBridgeCatalogSkeleton from './BusBridgeCatalogSkeleton.vue'
import BusBridgeItemMenu from './BusBridgeItemMenu.vue'
import type { BridgeCatalogChange } from './BusBridgeItemMenu.vue'
import Button from '@/components/ui/button/Button.vue'
import ScrollArea from '@/components/ui/scroll-area/ScrollArea.vue'
import type { BridgeCatalogGroupView, BridgeCatalogProjectView, BridgeCatalogThreadView } from '@/composables/useBridgeCatalog'

/** 目录树仅展示状态并与侧栏/移动抽屉共享同一份目录 owner 数据。 */
defineProps<{
    /** 目录首屏是否加载完成。 */
    catalogLoaded: boolean
    /** 目录加载失败文案。 */
    catalogError: string
    /** 群组总数，用于区分空状态与加载中。 */
    sidebarGroupsLength: number
    /** 当前选中的群组 ID。 */
    selectedChatId: string
    /** 当前选中的项目路径。 */
    selectedProjectPath: string
    /** 当前选中的会话 ID。 */
    selectedThreadId: string
    /** 查询群组是否展开。 */
    isGroupOpen: (chatId: string) => boolean
    /** 更新群组展开状态。 */
    setGroupOpen: (chatId: string, open: boolean) => void
    /** 群组排序拖拽配置。 */
    groupDragOptions: Sortable.Options
    /** 拦截拖拽结束触发的合成点击。 */
    guardGroupClick: (event: MouseEvent) => void
    /** 按下群标题时重置拖拽点击抑制状态。 */
    resetGroupClickGuard: () => void
    /** 键盘快捷键调整群组顺序。 */
    reorderGroup: (event: KeyboardEvent, chatId: string) => void
}>()

/** 按本地偏好排序后的群组清单（与目录 owner 的只读视图类型保持一致）。 */
const orderedGroups = defineModel<DeepReadonly<BridgeCatalogGroupView>[]>('orderedGroups', { required: true })

/** 上行交互均交回目录 owner 处理。 */
const emit = defineEmits<{
    /** 选中某个会话条目。 */
    'select-thread': [group: { chatId: string }, entry: DeepReadonly<Pick<BridgeCatalogProjectView, 'project' | 'available' | 'active'>>, thread: DeepReadonly<BridgeCatalogThreadView>]
    /** 在指定群组新建会话。 */
    'create-thread': [chatId: string]
    /** 打开指定群组的项目绑定设置。 */
    'open-project-settings': [chatId: string]
    /** 目录操作完成后通知上层刷新。 */
    'catalog-changed': [change: BridgeCatalogChange]
}>()

/** 国际化文案。 */
const { t } = useI18n()
</script>

<template>
    <div class="flex min-h-0 flex-1 flex-col">
        <BusBridgeCatalogSkeleton v-if="!catalogLoaded && !catalogError" />
        <div
            v-else-if="!catalogLoaded"
            class="flex min-h-0 flex-1 items-center justify-center p-5 text-center text-sm text-muted-foreground"
            role="alert"
        >
            {{ catalogError }}
        </div>
        <div
            v-else-if="!sidebarGroupsLength"
            class="flex min-h-0 flex-1 items-center justify-center p-5 text-center"
        >
            <div>
                <Icon
                    name="askx-objects:users"
                    class="mx-auto mb-2 size-6 text-muted-foreground"
                />
                <p class="text-sm font-medium">
                    {{ t('bridge.noGroups') }}
                </p>
                <p class="mt-1 text-xs text-muted-foreground">
                    {{ t('bridge.emptyGroupHint') }}
                </p>
            </div>
        </div>
        <ScrollArea
            v-else
            class="min-h-0 flex-1"
            viewport-class="px-2 py-3 [&>div]:!block [&>div]:!w-full [&>div]:!min-w-0"
        >
            <div>
                <CsDraggable
                    v-model="orderedGroups"
                    item-key="chatId"
                    insertion-indicator
                    handle=".bridge-group-drag-handle"
                    :options="groupDragOptions"
                    class="space-y-3"
                >
                    <template #default="{ item: group }">
                        <CollapsibleRoot
                            v-slot="{ open: groupExpanded }"
                            :open="isGroupOpen(group.chatId)"
                            :unmount-on-hide="false"
                            @update:open="setGroupOpen(group.chatId, $event)"
                        >
                            <div
                                class="group/row flex items-center gap-1 rounded-2xl p-1 transition-colors hover:bg-bridge-surface-subtle/80"
                                :class="group.chatId === selectedChatId ? 'bg-bridge-surface-subtle/90' : ''"
                            >
                                <CollapsibleTrigger as-child>
                                    <button
                                        type="button"
                                        class="bridge-group-drag-handle flex min-h-10 min-w-0 flex-1 cursor-grab items-center gap-2 rounded-xl bg-transparent px-1.5 py-1 text-left text-sm font-bold text-bridge-ink active:cursor-grabbing lg:min-h-9"
                                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                        :aria-label="t(groupExpanded ? 'bridge.collapseItem' : 'bridge.expandItem', { name: group.name })"
                                        @pointerdown="resetGroupClickGuard"
                                        @click.capture="guardGroupClick"
                                        @keydown="reorderGroup($event, group.chatId)"
                                    >
                                        <span
                                            class="inline-flex size-6 shrink-0 items-center justify-center rounded-full"
                                            :class="group.chatId === selectedChatId ? 'bg-bridge-accent text-bridge-accent-fg' : 'bg-bridge-accent-soft text-bridge-accent'"
                                        >
                                            <Icon
                                                name="askx-objects:users"
                                                class="size-3.5 shrink-0"
                                            />
                                        </span>
                                        <span
                                            class="min-w-0 truncate"
                                            :title="group.name"
                                        >{{ group.name }}</span>
                                    </button>
                                </CollapsibleTrigger>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    shape="pill"
                                    class="text-bridge-muted opacity-0 hover:bg-bridge-accent-soft hover:text-bridge-accent group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100"
                                    :aria-label="`${t('bridge.newSession')} · ${group.name}`"
                                    @click.stop="emit('create-thread', group.chatId)"
                                >
                                    <Icon name="askx-actions:add" />
                                </Button>
                            </div>
                            <CollapsibleContent class="overflow-hidden data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up motion-reduce:animate-none">
                                <div class="ml-3 border-l-2 border-dotted border-bridge-border pt-1.5 pl-2.5 lg:ml-3.5">
                                    <CsProgressiveList
                                        v-slot="{ items: visibleProjects }"
                                        :items="group.projects"
                                        :expanded="groupExpanded"
                                        :label="t('bridge.showMoreProjects', { name: group.name })"
                                        chunk-class="space-y-1"
                                        batch-class="pt-1"
                                    >
                                        <CollapsibleRoot
                                            v-for="entry in visibleProjects"
                                            :key="entry.project.path"
                                            v-slot="{ open: projectExpanded }"
                                            :default-open="entry.project.path === group.projects[0]?.project.path"
                                            :unmount-on-hide="false"
                                        >
                                            <div
                                                class="group/row flex items-center gap-1 rounded-2xl px-1 transition-colors hover:bg-bridge-surface-subtle/75"
                                                :class="[
                                                    entry.project.path === selectedProjectPath && group.chatId === selectedChatId ? 'bg-bridge-surface-subtle' : '',
                                                    !entry.active ? 'opacity-85' : '',
                                                ]"
                                            >
                                                <CollapsibleTrigger as-child>
                                                    <Button
                                                        variant="ghost"
                                                        :size="36"
                                                        class="min-h-10 min-w-0 flex-1 justify-start gap-2 px-1.5 text-[13px] font-semibold text-bridge-ink hover:bg-transparent active:bg-transparent lg:min-h-9"
                                                        :aria-label="t(projectExpanded ? 'bridge.collapseItem' : 'bridge.expandItem', { name: entry.project.name })"
                                                    >
                                                        <Icon
                                                            name="askx-objects:folder"
                                                            class="size-4 shrink-0"
                                                            :class="entry.active ? 'text-bridge-accent' : 'text-bridge-muted'"
                                                        />
                                                        <span
                                                            class="min-w-0 truncate"
                                                            :title="entry.project.name"
                                                        >{{ entry.project.name }}</span>
                                                        <span
                                                            v-if="!entry.available"
                                                            class="inline-flex shrink-0 items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive"
                                                            :title="t('bridge.projectUnavailableHint')"
                                                        >
                                                            <Icon
                                                                name="askx-status:error"
                                                                class="size-3"
                                                            />{{ t('bridge.projectUnavailable') }}
                                                        </span>
                                                        <span
                                                            v-else-if="!entry.active"
                                                            class="shrink-0 rounded-full border border-bridge-border-soft bg-bridge-surface-subtle px-2 py-0.5 text-[11px] font-medium text-bridge-muted"
                                                        >{{ t('bridge.history') }}</span>
                                                    </Button>
                                                </CollapsibleTrigger>

                                                <BusBridgeItemMenu
                                                    kind="project"
                                                    hover-only
                                                    :mutations-disabled="!entry.available"
                                                    :item-id="entry.project.path"
                                                    :label="entry.project.name"
                                                    @settings="emit('open-project-settings', group.chatId)"
                                                    @changed="emit('catalog-changed', $event)"
                                                />
                                                <Button
                                                    v-if="entry.active"
                                                    variant="ghost"
                                                    size="icon"
                                                    shape="pill"
                                                    class="text-bridge-muted opacity-0 hover:bg-bridge-accent-soft hover:text-bridge-accent group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100"
                                                    :aria-label="`${t('bridge.newSession')} · ${entry.project.name}`"
                                                    @click.stop="emit('create-thread', group.chatId)"
                                                >
                                                    <Icon name="askx-actions:add" />
                                                </Button>
                                            </div>
                                            <CollapsibleContent class="overflow-hidden data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up motion-reduce:animate-none">
                                                <div class="ml-2 border-l-2 border-dotted border-bridge-border pt-1 pl-2 lg:ml-2.5">
                                                    <CsProgressiveList
                                                        v-slot="{ items: visibleThreads }"
                                                        :items="entry.sessions"
                                                        :expanded="projectExpanded"
                                                        :label="t('bridge.showMoreThreads', { name: entry.project.name })"
                                                        chunk-class="space-y-0.5"
                                                        batch-class="pt-0.5"
                                                    >
                                                        <div
                                                            v-for="thread in visibleThreads"
                                                            :key="thread.id"
                                                            class="flex items-center gap-1 rounded-2xl transition-colors hover:bg-bridge-surface-subtle/75"
                                                            :class="thread.id === selectedThreadId ? 'bg-bridge-accent-soft' : ''"
                                                        >
                                                            <Button
                                                                variant="ghost"
                                                                :size="36"
                                                                class="min-h-10 min-w-0 flex-1 justify-start px-2.5 text-left text-[13px] hover:bg-transparent active:bg-transparent lg:min-h-9"
                                                                :class="thread.id === selectedThreadId ? 'font-semibold text-bridge-ink' : 'text-bridge-muted'"
                                                                @click="emit('select-thread', group, entry, thread)"
                                                            >
                                                                <Icon
                                                                    name="askx-objects:chat"
                                                                    class="size-3.5 shrink-0"
                                                                    :class="thread.id === selectedThreadId ? 'text-bridge-accent' : 'text-bridge-muted'"
                                                                /><span
                                                                    class="min-w-0 truncate"
                                                                    :title="thread.title || thread.id"
                                                                >{{ thread.title || thread.id }}</span>
                                                            </Button>
                                                            <BusBridgeItemMenu
                                                                kind="thread"
                                                                :disabled="!entry.available"
                                                                :item-id="thread.id"
                                                                :project-path="entry.project.path"
                                                                :label="thread.title || thread.id"
                                                                @changed="emit('catalog-changed', $event)"
                                                            />
                                                        </div>
                                                    </CsProgressiveList>
                                                </div>
                                            </CollapsibleContent>
                                        </CollapsibleRoot>
                                    </CsProgressiveList>
                                    <div
                                        v-if="!group.projects.length"
                                        class="px-2 py-2 text-xs text-muted-foreground"
                                    >
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            class="block font-normal"
                                            @click="emit('open-project-settings', group.chatId)"
                                        >
                                            {{ t('bridge.linkProjects') }}
                                        </Button>
                                    </div>
                                </div>
                            </CollapsibleContent>
                        </CollapsibleRoot>
                    </template>
                    <template #preview="{ item }">
                        <div class="flex min-w-0 items-center gap-2 text-sm font-semibold">
                            <Icon
                                name="askx-objects:users"
                                class="size-4 shrink-0"
                            />
                            <span class="truncate">{{ item.name }}</span>
                        </div>
                    </template>
                </CsDraggable>
            </div>
        </ScrollArea>
    </div>
</template>
