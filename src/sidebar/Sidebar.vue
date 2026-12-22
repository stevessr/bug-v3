<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch
} from 'vue'

import LazyEmojiGrid from '../popup/components/LazyEmojiGrid.vue'
import { usePopup } from '../popup/usePopup'
import { useEmojiImages } from '../composables/useEmojiImages'

// Agent 面板异步加载：包含浏览器 AI runtime / marked / dompurify / MathML 渲染
// 等大型依赖，仅在用户切到 agent 视图时再下载
const Agent = defineAsyncComponent(() => import('./Agent.vue'))

import CachedImage from '@/components/CachedImage.vue'
import type { Emoji } from '@/types/type'
import { shouldUseImageCache } from '@/utils/imageCachePolicy'

const { t, initI18n } = useI18n()
void initI18n()

const { emojiStore, showCopyToast, selectEmoji, openOptions } = usePopup({ manageUrl: false })

const SIDEBAR_PANEL_KEY = 'sidebar-active-panel'

const activeView = ref<'emoji' | 'agent'>('emoji')
try {
  const stored = localStorage.getItem(SIDEBAR_PANEL_KEY)
  if (stored === 'agent' || stored === 'emoji') {
    activeView.value = stored
  }
} catch {
  // ignore storage errors
}

watch(activeView, value => {
  try {
    localStorage.setItem(SIDEBAR_PANEL_KEY, value)
  } catch {
    // ignore storage errors
  }
})

const setActiveView = (value: 'emoji' | 'agent') => {
  activeView.value = value
}

// 分组图标缓存
const groupIconSources = shallowRef<Map<string, string>>(new Map())

// 获取搜索结果中表情的图片 URL（优先使用缓存）
const getSearchEmojiSrc = (emoji: Emoji): string => {
  return searchImageSources.value.get(emoji.id) || getImageSrcSync(emoji)
}

// 获取分组图标 URL（优先使用缓存）
const getGroupIconSrc = (icon: string, groupId: string): string => {
  return groupIconSources.value.get(groupId) || icon
}

const isImageIcon = (icon?: string): boolean => {
  return Boolean(icon && (icon.startsWith('http') || icon.startsWith('data:')))
}

// 异步加载分组图标缓存
watch(
  () => emojiStore.sortedGroups,
  async groups => {
    if (!shouldUseImageCache(emojiStore.settings)) return

    const { getCachedImage } = await import('../utils/imageCache')
    const newMap = new Map<string, string>()

    const entries = await Promise.all(
      groups.map(async group => {
        if (!isImageIcon(group.icon)) {
          return null
        }
        try {
          const cachedUrl = await getCachedImage(group.icon)
          return cachedUrl ? ([group.id, cachedUrl] as const) : null
        } catch {
          return null
        }
      })
    )
    for (const entry of entries) {
      if (entry) newMap.set(entry[0], entry[1])
    }

    groupIconSources.value = newMap
  },
  { immediate: true }
)

const setActiveHandler = (id: string) => {
  emojiStore.activeGroupId = id
  // Note: In read-only mode (sidebar/popup), we don't persist settings changes
  // This prevents accidental data corruption
}

const activeGroup = computed(() => {
  return emojiStore.sortedGroups.find(g => g.id === emojiStore.activeGroupId)
})

const groupNameById = computed(() => {
  const map = new Map<string, string>()
  for (const group of emojiStore.sortedGroups) {
    map.set(group.id, group.name)
  }
  return map
})

interface GroupOption {
  id: string
  name: string
  icon: string
  isVirtual: boolean
}

// 虛擬分組配置
const virtualGroups = computed<GroupOption[]>(() => [
  {
    id: 'all-emojis',
    name: t('allEmojis'),
    icon: '🔍',
    isVirtual: true
  }
])

const allGroupOptions = computed<GroupOption[]>(() => [
  ...virtualGroups.value,
  ...emojiStore.sortedGroups.map(group => ({
    id: group.id,
    name: group.name,
    icon: group.icon || '',
    isVirtual: false
  }))
])

const selectedGroupOption = computed<GroupOption | undefined>(() => {
  return allGroupOptions.value.find(option => option.id === emojiStore.activeGroupId)
})

// 轻量原生可搜索分组选择器（避免在 sidebar 首屏引入 Ant Design Select / rc-trigger）
const isGroupMenuOpen = ref(false)
const groupFilterQuery = ref('')
const highlightedOptionIndex = ref(0)
const groupSelectRef = ref<HTMLElement | null>(null)
const groupFilterInputRef = ref<HTMLInputElement | null>(null)

const filteredGroupOptions = computed<GroupOption[]>(() => {
  const q = groupFilterQuery.value.trim().toLowerCase()
  if (!q) return allGroupOptions.value
  return allGroupOptions.value.filter(option => option.name.toLowerCase().includes(q))
})

const closeGroupMenu = () => {
  isGroupMenuOpen.value = false
  groupFilterQuery.value = ''
}

const toggleGroupMenu = () => {
  if (isGroupMenuOpen.value) {
    closeGroupMenu()
    return
  }
  isGroupMenuOpen.value = true
  const currentIdx = filteredGroupOptions.value.findIndex(
    option => option.id === emojiStore.activeGroupId
  )
  highlightedOptionIndex.value = currentIdx >= 0 ? currentIdx : 0
  void nextTick(() => {
    groupFilterInputRef.value?.focus()
  })
}

const selectGroupOption = (id: string) => {
  setActiveHandler(id)
  closeGroupMenu()
}

const handleGroupFilterKeydown = (event: KeyboardEvent) => {
  const options = filteredGroupOptions.value
  if (event.key === 'Escape') {
    event.preventDefault()
    closeGroupMenu()
    return
  }
  if (options.length === 0) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    highlightedOptionIndex.value = (highlightedOptionIndex.value + 1) % options.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    highlightedOptionIndex.value =
      (highlightedOptionIndex.value - 1 + options.length) % options.length
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const target = options[highlightedOptionIndex.value] || options[0]
    if (target) {
      selectGroupOption(target.id)
    }
  }
}

const handleOutsidePointerDown = (event: PointerEvent) => {
  const root = groupSelectRef.value
  if (root && event.target instanceof Node && !root.contains(event.target)) {
    closeGroupMenu()
  }
}

watch(isGroupMenuOpen, open => {
  if (open) {
    document.addEventListener('pointerdown', handleOutsidePointerDown)
  } else {
    document.removeEventListener('pointerdown', handleOutsidePointerDown)
  }
})

watch(groupFilterQuery, () => {
  highlightedOptionIndex.value = 0
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointerDown)
})

// 搜索功能
const searchQuery = computed({
  get: () => emojiStore.searchQuery,
  set: (value: string) => {
    emojiStore.searchQuery = value
  }
})

interface SearchableEmojiEntry {
  emoji: Emoji
  lowerName: string
  lowerTags: string[] | null
}

// 预规范化名称与标签，避免每次按键对全部表情重复执行 toLowerCase() 与对象浅拷贝
const searchableEntries = computed<SearchableEmojiEntry[]>(() => {
  const entries: SearchableEmojiEntry[] = []
  for (const group of emojiStore.sortedGroups) {
    if (group.id === 'favorites' || !group.emojis) continue
    for (const emoji of group.emojis) {
      entries.push({
        emoji,
        lowerName: emoji.name.toLowerCase(),
        lowerTags:
          emoji.tags && emoji.tags.length > 0 ? emoji.tags.map(tag => tag.toLowerCase()) : null
      })
    }
  }
  return entries
})

// 過濾後的表情（支持按名稱和標籤搜索）
const filteredEmojis = computed<Emoji[]>(() => {
  const trimmed = searchQuery.value.trim()
  if (!trimmed) {
    return []
  }

  const query = trimmed.toLowerCase()
  const matched: Emoji[] = []

  for (const entry of searchableEntries.value) {
    if (
      entry.lowerName.includes(query) ||
      (entry.lowerTags !== null && entry.lowerTags.some(tag => tag.includes(query)))
    ) {
      matched.push(entry.emoji)
    }
  }

  return matched
})

// 使用 useEmojiImages 处理搜索结果的图片缓存
const { imageSources: searchImageSources, getImageSrcSync } = useEmojiImages(
  () => filteredEmojis.value,
  { preload: true, preloadBatchSize: 5 }
)

// 緩存「所有表情」虛擬分組，避免單次渲染重複拼接兩遍
const allGroupEmojis = computed(() => {
  const allEmojis: Emoji[] = []
  for (const group of emojiStore.sortedGroups) {
    if (group.id === 'favorites' || !group.emojis) continue
    allEmojis.push(...group.emojis)
  }
  return allEmojis
})

// 處理表情點擊
const handleEmojiClick = (emoji: Emoji) => {
  selectEmoji(emoji)
}

// 清空搜索
const clearSearch = () => {
  emojiStore.searchQuery = ''
}
</script>

<template>
  <div class="sidebar-container">
    <div class="sidebar-header">
      <div class="flex items-center justify-between px-3 py-2">
        <div class="flex flex-col">
          <span class="sidebar-title">
            {{ activeView === 'emoji' ? t('sidebarEmojisTitle') : t('sidebarAssistantTitle') }}
          </span>
          <span class="sidebar-subtitle">
            {{
              activeView === 'emoji'
                ? t('sidebarEmojisDescription')
                : t('sidebarAssistantDescription')
            }}
          </span>
        </div>
        <div class="sidebar-toggle">
          <button
            type="button"
            class="sidebar-toggle-button"
            :class="{ active: activeView === 'agent' }"
            @click="setActiveView('agent')"
          >
            助手
          </button>
          <button
            type="button"
            class="sidebar-toggle-button"
            :class="{ active: activeView === 'emoji' }"
            @click="setActiveView('emoji')"
          >
            表情
          </button>
        </div>
      </div>
    </div>

    <Agent v-if="activeView === 'agent'" class="flex-1 min-h-0" />

    <template v-else>
      <!-- 搜索和分组选择 -->
      <div class="sidebar-search-section">
        <!-- 表情搜索 -->
        <div
          v-if="emojiStore.settings.showSearchBar || emojiStore.activeGroupId === 'all-emojis'"
          class="relative"
        >
          <input
            v-model="searchQuery"
            type="text"
            :placeholder="t('searchEmojiNamesOrTags')"
            :title="t('searchEmojiNamesOrTagsTitle')"
            class="sidebar-search-input"
          />
          <button
            v-if="searchQuery.trim()"
            type="button"
            @click="clearSearch"
            class="sidebar-clear-btn"
            :title="t('clearSearch')"
          >
            ✕
          </button>
          <svg
            v-else
            class="sidebar-search-icon"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            ></path>
          </svg>
        </div>

        <!-- 分组选择（轻量原生可搜索下拉） -->
        <div ref="groupSelectRef" class="sidebar-group-select">
          <button
            type="button"
            class="sidebar-select-trigger"
            :aria-expanded="isGroupMenuOpen"
            aria-haspopup="listbox"
            @click="toggleGroupMenu"
          >
            <span v-if="selectedGroupOption" class="sidebar-select-value">
              <CachedImage
                v-if="!selectedGroupOption.isVirtual && isImageIcon(selectedGroupOption.icon)"
                :src="getGroupIconSrc(selectedGroupOption.icon, selectedGroupOption.id)"
                class="w-4 h-4 inline-block shrink-0"
              />
              <span v-else-if="selectedGroupOption.icon" class="shrink-0">
                {{ selectedGroupOption.icon }}
              </span>
              <span class="truncate">{{ selectedGroupOption.name }}</span>
              <span v-if="selectedGroupOption.isVirtual" class="sidebar-virtual-label">
                {{ t('virtualGroup') }}
              </span>
            </span>
            <span v-else class="sidebar-select-placeholder">
              {{ t('selectGroupPlaceholder') }}
            </span>
            <svg
              class="sidebar-select-chevron"
              :class="{ open: isGroupMenuOpen }"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>

          <div v-if="isGroupMenuOpen" class="sidebar-select-dropdown" role="listbox">
            <div class="sidebar-select-filter-wrap">
              <input
                ref="groupFilterInputRef"
                v-model="groupFilterQuery"
                type="text"
                :placeholder="t('selectGroupPlaceholder')"
                class="sidebar-select-filter"
                @keydown="handleGroupFilterKeydown"
              />
            </div>
            <div class="sidebar-select-options">
              <button
                v-for="(option, index) in filteredGroupOptions"
                :key="option.id"
                type="button"
                role="option"
                :aria-selected="option.id === emojiStore.activeGroupId"
                class="sidebar-select-option"
                :class="{
                  selected: option.id === emojiStore.activeGroupId,
                  highlighted: index === highlightedOptionIndex
                }"
                @mouseenter="highlightedOptionIndex = index"
                @click="selectGroupOption(option.id)"
              >
                <CachedImage
                  v-if="!option.isVirtual && isImageIcon(option.icon)"
                  :src="getGroupIconSrc(option.icon, option.id)"
                  class="w-4 h-4 inline-block shrink-0"
                />
                <span v-else-if="option.icon" class="shrink-0">{{ option.icon }}</span>
                <span class="truncate">{{ option.name }}</span>
                <span v-if="option.isVirtual" class="sidebar-virtual-label">
                  {{ t('virtualGroup') }}
                </span>
              </button>
              <div v-if="filteredGroupOptions.length === 0" class="sidebar-select-empty">
                {{ t('noMatchingEmojisFound') }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 表情网格 -->
      <div class="sidebar-body">
        <!-- 搜索模式 - 顯示搜索結果 -->
        <template v-if="searchQuery.trim()">
          <div class="p-3">
            <div class="sidebar-search-result-info">
              {{ t('searchResultsFound', { query: searchQuery, count: filteredEmojis.length }) }}
            </div>
            <div v-if="filteredEmojis.length === 0" class="sidebar-empty">
              <div class="text-2xl mb-2">🔍</div>
              <div>{{ t('noMatchingEmojisFound') }}</div>
            </div>
            <div
              v-else
              class="grid gap-2"
              :style="{
                gridTemplateColumns: `repeat(${emojiStore.settings.gridColumns || 6}, minmax(0, 1fr))`
              }"
            >
              <div
                v-for="emoji in filteredEmojis"
                :key="`${emoji.groupId}:${emoji.id}`"
                @click="handleEmojiClick(emoji)"
                class="sidebar-emoji-item"
                :title="`${emoji.name} (${groupNameById.get(emoji.groupId) || ''})
${t('tagsLabel', [emoji.tags?.join(', ') || t('noTags')])}`"
              >
                <div class="sidebar-emoji-thumb">
                  <CachedImage
                    :src="getSearchEmojiSrc(emoji)"
                    :alt="emoji.name"
                    class="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
                <div class="sidebar-emoji-name">
                  {{ emoji.name }}
                </div>
                <!-- 標籤顯示 -->
                <div v-if="emoji.tags && emoji.tags.length > 0" class="mt-1">
                  <div class="flex flex-wrap gap-1">
                    <span v-for="tag in emoji.tags.slice(0, 2)" :key="tag" class="sidebar-tag">
                      {{ tag }}
                    </span>
                    <span v-if="emoji.tags.length > 2" class="sidebar-tag-more">
                      +{{ emoji.tags.length - 2 }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- 虛擬分組 - 所有表情 -->
        <template v-else-if="emojiStore.activeGroupId === 'all-emojis'">
          <div class="p-3">
            <div class="sidebar-search-result-info">
              {{ t('showAllEmojis', { count: allGroupEmojis.length }) }}
            </div>
            <LazyEmojiGrid
              :emojis="allGroupEmojis"
              :isLoading="emojiStore.isLoading"
              :favorites="emojiStore.favorites"
              :gridColumns="emojiStore.settings.gridColumns"
              :emptyMessage="t('noEmojisYet')"
              :showAddButton="false"
              groupId="all-emojis"
              isActive
              @select="selectEmoji"
              @openOptions="openOptions"
            />
          </div>
        </template>

        <!-- 普通分組 -->
        <template v-else-if="activeGroup">
          <LazyEmojiGrid
            :key="activeGroup.id"
            :emojis="activeGroup.emojis || []"
            :isLoading="emojiStore.isLoading"
            :favorites="emojiStore.favorites"
            :gridColumns="emojiStore.settings.gridColumns"
            :emptyMessage="t('groupHasNoEmojisInDetail')"
            showAddButton
            :groupId="activeGroup.id"
            isActive
            @select="selectEmoji"
            @openOptions="openOptions"
          />
        </template>
      </div>

      <!-- 复制成功提示 -->
      <div v-if="showCopyToast" class="sidebar-toast">
        {{ t('linkCopiedToClipboard') }}
      </div>
    </template>
  </div>
</template>

<style>
html,
body,
#app {
  height: 100%;
  margin: 0;
}

.sidebar-container {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 100vh;
  max-width: 100%;
  max-height: 100%;
  min-width: 200px;
  min-height: 200px;
  box-sizing: border-box;
  overflow: auto;
  background-color: var(--md3-surface);
  color: var(--md3-on-surface);
}

.sidebar-header {
  flex-shrink: 0;
  border-bottom: 1px solid var(--md3-outline-variant);
  background-color: var(--md3-surface-container-low);
}

.sidebar-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--md3-on-surface);
}

.sidebar-subtitle {
  font-size: 11px;
  color: var(--md3-on-surface-variant);
}

.sidebar-toggle {
  display: inline-flex;
  border-radius: 999px;
  background: var(--md3-surface-container-highest);
  padding: 2px;
  gap: 2px;
}

.sidebar-toggle-button {
  border: none;
  background: transparent;
  padding: 4px 10px;
  font-size: 12px;
  border-radius: 999px;
  color: var(--md3-on-surface-variant);
  cursor: pointer;
  transition: all 0.2s ease;
}

.sidebar-toggle-button.active {
  background: var(--md3-primary);
  color: var(--md3-on-primary);
}

.sidebar-search-section {
  padding: 8px;
  border-bottom: 1px solid var(--md3-outline-variant);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sidebar-search-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 30px 6px 12px;
  font-size: 14px;
  border: 1px solid var(--md3-outline);
  border-radius: 8px;
  background-color: var(--md3-surface);
  color: var(--md3-on-surface);
}

.sidebar-search-input:focus {
  outline: none;
  border-color: var(--md3-primary);
  box-shadow: 0 0 0 2px var(--md3-primary-container);
}

.sidebar-clear-btn {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--md3-on-surface-variant);
  background: none;
  border: none;
  cursor: pointer;
}

.sidebar-clear-btn:hover {
  color: var(--md3-on-surface);
}

.sidebar-search-icon {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  pointer-events: none;
  color: var(--md3-on-surface-variant);
}

.sidebar-group-select {
  position: relative;
  width: 100%;
}

.sidebar-select-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  font-size: 13px;
  border: 1px solid var(--md3-outline);
  border-radius: 8px;
  background-color: var(--md3-surface);
  color: var(--md3-on-surface);
  cursor: pointer;
  text-align: left;
  box-sizing: border-box;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.sidebar-select-trigger:hover {
  border-color: var(--md3-primary);
}

.sidebar-select-trigger:focus-visible {
  outline: none;
  border-color: var(--md3-primary);
  box-shadow: 0 0 0 2px var(--md3-primary-container);
}

.sidebar-select-value {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.sidebar-select-placeholder {
  color: var(--md3-on-surface-variant);
}

.sidebar-select-chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--md3-on-surface-variant);
  transition: transform 0.15s ease;
}

.sidebar-select-chevron.open {
  transform: rotate(180deg);
}

.sidebar-select-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 40;
  border: 1px solid var(--md3-outline-variant);
  border-radius: 10px;
  background-color: var(--md3-surface-container-high, var(--md3-surface));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
  overflow: hidden;
}

.sidebar-select-filter-wrap {
  padding: 6px;
  border-bottom: 1px solid var(--md3-outline-variant);
}

.sidebar-select-filter {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  font-size: 12px;
  border: 1px solid var(--md3-outline-variant);
  border-radius: 6px;
  background-color: var(--md3-surface);
  color: var(--md3-on-surface);
}

.sidebar-select-filter:focus {
  outline: none;
  border-color: var(--md3-primary);
}

.sidebar-select-options {
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
}

.sidebar-select-option {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--md3-on-surface);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.sidebar-select-option.highlighted,
.sidebar-select-option:hover {
  background-color: var(--md3-surface-container-highest);
}

.sidebar-select-option.selected {
  background-color: var(--md3-primary-container);
  color: var(--md3-on-primary-container);
  font-weight: 600;
}

.sidebar-select-empty {
  padding: 12px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--md3-on-surface-variant);
}

.sidebar-virtual-label {
  font-size: 11px;
  color: var(--md3-on-surface-variant);
  margin-left: auto;
  flex-shrink: 0;
}

.sidebar-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.sidebar-body > * {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.sidebar-search-result-info {
  font-size: 14px;
  color: var(--md3-on-surface-variant);
  margin-bottom: 12px;
}

.sidebar-empty {
  text-align: center;
  padding: 32px 0;
  color: var(--md3-on-surface-variant);
}

.sidebar-emoji-item {
  position: relative;
  cursor: pointer;
  padding: 8px;
  border-radius: 12px;
  transition: background-color 0.2s ease;
}

.sidebar-emoji-item:hover {
  background-color: var(--md3-surface-container-high);
}

.sidebar-emoji-thumb {
  aspect-ratio: 1;
  background-color: var(--md3-surface-container);
  border-radius: 8px;
  overflow: hidden;
}

.sidebar-emoji-name {
  font-size: 12px;
  text-align: center;
  color: var(--md3-on-surface);
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-tag {
  display: inline-block;
  padding: 2px 6px;
  font-size: 11px;
  background-color: var(--md3-primary-container);
  color: var(--md3-on-primary-container);
  border-radius: 4px;
}

.sidebar-tag-more {
  font-size: 11px;
  color: var(--md3-on-surface-variant);
}

.sidebar-toast {
  position: fixed;
  bottom: 16px;
  right: 16px;
  background-color: var(--md3-tertiary);
  color: var(--md3-on-tertiary);
  padding: 12px 16px;
  border-radius: 8px;
  box-shadow: 0 4px 12px var(--md3-shadow);
  z-index: 50;
  font-size: 14px;
  animation: pulse 2s infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.7;
  }
}

@media (min-width: 768px) {
  .sidebar-container {
    width: 100%;
    height: 100%;
    min-width: 400px;
    min-height: 500px;
  }
}

@media (max-width: 767px) {
  html,
  body {
    margin: 0;
    padding: 0;
    width: 100%;
    min-width: 400px;
    height: 100%;
    min-height: 400px;
    overflow: hidden;
  }

  .sidebar-container {
    width: 100%;
    height: 100%;
    min-width: 200px;
    min-height: 200px;
  }
}

@media screen {
  .sidebar-container {
    min-width: 200px !important;
    min-height: 200px !important;
  }
}
</style>
