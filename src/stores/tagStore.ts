/**
 * Tag Store
 * Handles tag management for emojis including add, remove, search
 */

import type { Ref, ComputedRef } from 'vue'
import { computed } from 'vue'

import type { SaveControl } from './core/types'

import type { Emoji, EmojiGroup } from '@/types/type'

export interface TagStoreOptions {
  groups: Ref<EmojiGroup[]>
  selectedTags: Ref<string[]>
  saveControl: SaveControl
}

/**
 * Clean and normalize a tag
 */
function cleanTag(tag: string): string {
  return tag.trim().toLowerCase()
}

export function useTagStore(options: TagStoreOptions) {
  const { groups, selectedTags, saveControl } = options

  // --- Helper to find emoji and its owning group by ID ---
  const findEmojiWithGroup = (emojiId: string): { emoji: Emoji; group: EmojiGroup } | undefined => {
    for (const group of groups.value) {
      const emojis = group.emojis || []
      const emoji = emojis.find(e => e && e.id === emojiId)
      if (emoji) return { emoji, group }
    }
    return undefined
  }

  const findEmojiInGroups = (emojiId: string): Emoji | undefined => {
    return findEmojiWithGroup(emojiId)?.emoji
  }

  // --- Tag Operations ---

  /**
   * Add a tag to an emoji
   */
  const addTagToEmoji = (emojiId: string, tag: string): boolean => {
    const cleaned = cleanTag(tag)
    if (!cleaned) return false

    const found = findEmojiWithGroup(emojiId)
    if (!found) return false
    const { emoji, group } = found

    if (!emoji.tags) {
      emoji.tags = []
    }

    if (!emoji.tags.includes(cleaned)) {
      emoji.tags.push(cleaned)
      saveControl.onTagsAdded?.([cleaned])
      saveControl.markGroupDirty?.(group.id)
      saveControl.maybeSave()
      return true
    }
    return false
  }

  /**
   * Remove a tag from an emoji
   */
  const removeTagFromEmoji = (emojiId: string, tag: string): boolean => {
    const cleaned = cleanTag(tag)
    const found = findEmojiWithGroup(emojiId)

    if (found?.emoji.tags) {
      const index = found.emoji.tags.indexOf(cleaned)
      if (index !== -1) {
        found.emoji.tags.splice(index, 1)
        saveControl.onTagsRemoved?.([cleaned])
        saveControl.markGroupDirty?.(found.group.id)
        saveControl.maybeSave()
        return true
      }
    }
    return false
  }

  /**
   * Set all tags for an emoji
   */
  const setEmojiTags = (emojiId: string, tags: string[]): boolean => {
    // 优化：使用 reduce 单次遍历替代 .map().filter()
    const cleanedTags = tags.reduce((acc, tag) => {
      const cleaned = cleanTag(tag)
      if (cleaned) acc.push(cleaned)
      return acc
    }, [] as string[])

    const found = findEmojiWithGroup(emojiId)

    if (found) {
      const prevTags = found.emoji.tags
      found.emoji.tags = cleanedTags
      saveControl.onTagsRemoved?.(prevTags)
      saveControl.onTagsAdded?.(cleanedTags)
      saveControl.markGroupDirty?.(found.group.id)
      saveControl.maybeSave()
      return true
    }
    return false
  }

  /**
   * Add a tag to multiple emojis (O(N) single pass via Set)
   */
  const addTagToMultipleEmojis = (emojiIds: string[], tag: string): number => {
    const cleaned = cleanTag(tag)
    if (!cleaned || emojiIds.length === 0) return 0

    const targetIds = new Set(emojiIds)
    saveControl.beginBatch()
    try {
      let changedCount = 0
      for (const group of groups.value) {
        const emojis = group.emojis || []
        let groupModified = false
        for (const emoji of emojis) {
          if (!emoji || !targetIds.has(emoji.id)) continue
          if (!emoji.tags) {
            emoji.tags = []
          }
          if (!emoji.tags.includes(cleaned)) {
            emoji.tags.push(cleaned)
            saveControl.onTagsAdded?.([cleaned])
            changedCount++
            groupModified = true
          }
        }
        if (groupModified) {
          saveControl.markGroupDirty?.(group.id)
        }
      }
      return changedCount
    } finally {
      void saveControl.endBatch()
    }
  }

  /**
   * Remove a tag from multiple emojis (O(N) single pass via Set)
   */
  const removeTagFromMultipleEmojis = (emojiIds: string[], tag: string): number => {
    const cleaned = cleanTag(tag)
    if (!cleaned || emojiIds.length === 0) return 0

    const targetIds = new Set(emojiIds)
    saveControl.beginBatch()
    try {
      let changedCount = 0
      for (const group of groups.value) {
        const emojis = group.emojis || []
        let groupModified = false
        for (const emoji of emojis) {
          if (!emoji?.tags || !targetIds.has(emoji.id)) continue
          const index = emoji.tags.indexOf(cleaned)
          if (index !== -1) {
            emoji.tags.splice(index, 1)
            saveControl.onTagsRemoved?.([cleaned])
            changedCount++
            groupModified = true
          }
        }
        if (groupModified) {
          saveControl.markGroupDirty?.(group.id)
        }
      }
      return changedCount
    } finally {
      void saveControl.endBatch()
    }
  }

  /**
   * Get tags for an emoji
   */
  const getEmojiTags = (emojiId: string): string[] => {
    const emoji = findEmojiInGroups(emojiId)
    return emoji?.tags || []
  }

  /**
   * Find all emojis with a specific tag
   */
  const findEmojisByTag = (tag: string): Emoji[] => {
    const cleaned = cleanTag(tag)
    const result: Emoji[] = []

    for (const group of groups.value) {
      const emojis = group.emojis || []
      for (const emoji of emojis) {
        if (emoji?.tags?.includes(cleaned)) {
          result.push(emoji)
        }
      }
    }

    return result
  }

  // --- Tag Filtering ---

  /**
   * Set selected tags for filtering
   */
  const setSelectedTags = (tags: string[]): void => {
    selectedTags.value = tags
  }

  /**
   * Toggle a tag in the filter
   */
  const toggleTagFilter = (tag: string): void => {
    const index = selectedTags.value.indexOf(tag)
    if (index === -1) {
      selectedTags.value.push(tag)
    } else {
      selectedTags.value.splice(index, 1)
    }
  }

  /**
   * Clear all tag filters
   */
  const clearTagFilters = (): void => {
    selectedTags.value = []
  }

  // --- Computed ---

  // 优化：缓存 allTags 计算结果
  let cachedAllTags: string[] = []
  let cachedAllTagsSnapshot = 0

  /**
   * Get all unique tags across all emojis
   */
  const allTags: ComputedRef<string[]> = computed(() => {
    // 计算当前快照（分组数量 + 总表情数量）
    const currentSnapshot =
      groups.value.length + groups.value.reduce((sum, g) => sum + (g.emojis?.length || 0), 0)

    // 只有当数据变化时才重新计算
    if (currentSnapshot !== cachedAllTagsSnapshot) {
      const tagSet = new Set<string>()

      for (const group of groups.value) {
        const emojis = group.emojis || []
        for (const emoji of emojis) {
          if (emoji?.tags) {
            for (const tag of emoji.tags) {
              tagSet.add(tag)
            }
          }
        }
      }

      cachedAllTags = Array.from(tagSet).sort()
      cachedAllTagsSnapshot = currentSnapshot
    }

    return cachedAllTags
  })

  // 优化：缓存 tagUsageCounts 计算结果
  let cachedTagUsageCounts: Record<string, number> = {}
  let cachedTagUsageSnapshot = 0

  /**
   * Get tag usage counts
   */
  const tagUsageCounts: ComputedRef<Record<string, number>> = computed(() => {
    // 计算当前快照（分组数量 + 总表情数量）
    const currentSnapshot =
      groups.value.length + groups.value.reduce((sum, g) => sum + (g.emojis?.length || 0), 0)

    // 只有当数据变化时才重新计算
    if (currentSnapshot !== cachedTagUsageSnapshot) {
      const counts: Record<string, number> = {}

      for (const group of groups.value) {
        const emojis = group.emojis || []
        for (const emoji of emojis) {
          if (emoji?.tags) {
            for (const tag of emoji.tags) {
              counts[tag] = (counts[tag] || 0) + 1
            }
          }
        }
      }

      cachedTagUsageCounts = counts
      cachedTagUsageSnapshot = currentSnapshot
    }

    return cachedTagUsageCounts
  })

  return {
    // Tag operations
    addTagToEmoji,
    removeTagFromEmoji,
    setEmojiTags,
    addTagToMultipleEmojis,
    removeTagFromMultipleEmojis,
    getEmojiTags,
    findEmojisByTag,

    // Filtering
    setSelectedTags,
    toggleTagFilter,
    clearTagFilters,

    // Computed
    allTags,
    tagUsageCounts
  }
}

export type TagStore = ReturnType<typeof useTagStore>
