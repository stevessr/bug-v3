import { defineStore } from 'pinia'
import { shallowRef, ref, toRaw } from 'vue'

import type { Emoji, EmojiGroup } from '@/types/type'

interface NormalizedSearchEntry {
  nameLower: string
  tagsLower: string[]
}

/**
 * 搜索索引 Store
 * 使用紧凑的预归一化条目表（替代逐字符 Set Trie），
 * 大幅降低内存占用，修复前缀共享词删除问题，并保证 0 命中时不再退回全量线性扫描。
 */
export const useSearchIndexStore = defineStore('searchIndex', () => {
  const entries = shallowRef<Map<string, NormalizedSearchEntry>>(new Map())
  const searchIndexValid = ref(false)
  let buildGeneration = 0

  const normalizeEmoji = (emoji: Emoji): NormalizedSearchEntry => ({
    nameLower: (emoji.name || '').toLowerCase(),
    tagsLower: emoji.tags ? emoji.tags.map(tag => tag.toLowerCase()) : []
  })

  const buildSearchIndex = async (groups: EmojiGroup[], chunkSize = 400): Promise<void> => {
    const generation = ++buildGeneration
    const nextEntries = new Map<string, NormalizedSearchEntry>()
    const rawGroups = toRaw(groups)
    let processed = 0

    for (const group of rawGroups) {
      if (!group?.emojis) continue
      const rawEmojis = toRaw(group.emojis)
      for (const emoji of rawEmojis) {
        if (!emoji?.id) continue
        nextEntries.set(emoji.id, normalizeEmoji(emoji))
        processed++

        if (chunkSize > 0 && processed % chunkSize === 0) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          if (generation !== buildGeneration) {
            return
          }
        }
      }
    }

    if (generation !== buildGeneration) {
      return
    }

    entries.value = nextEntries
    searchIndexValid.value = true
  }

  const addEmojiToIndex = (emoji: Emoji) => {
    if (!searchIndexValid.value || !emoji?.id) return
    entries.value.set(emoji.id, normalizeEmoji(emoji))
  }

  const removeEmojiFromIndex = (emoji: Emoji) => {
    if (!searchIndexValid.value || !emoji?.id) return
    entries.value.delete(emoji.id)
  }

  const updateEmojiInIndex = (_oldEmoji: Emoji, newEmoji: Emoji) => {
    if (!searchIndexValid.value) return
    if (_oldEmoji?.id && _oldEmoji.id !== newEmoji?.id) {
      entries.value.delete(_oldEmoji.id)
    }
    if (newEmoji?.id) {
      entries.value.set(newEmoji.id, normalizeEmoji(newEmoji))
    }
  }

  const invalidateSearchIndex = () => {
    buildGeneration++
    searchIndexValid.value = false
    entries.value = new Map()
  }

  /**
   * 执行搜索查询
   * - 仅当查询为空或索引尚未构建完成时返回 null
   * - 索引有效且 0 命中时返回空 Set，避免调用方再执行全量线性降级扫描
   */
  const search = (query: string): Set<string> | null => {
    if (!query || !searchIndexValid.value) return null

    const queryLower = query.toLowerCase().trim()
    if (!queryLower) return null

    const matches = new Set<string>()
    for (const [id, entry] of entries.value) {
      if (entry.nameLower.includes(queryLower)) {
        matches.add(id)
        continue
      }
      for (let i = 0; i < entry.tagsLower.length; i++) {
        if (entry.tagsLower[i].includes(queryLower)) {
          matches.add(id)
          break
        }
      }
    }

    return matches
  }

  return {
    searchIndexValid,

    buildSearchIndex,
    addEmojiToIndex,
    removeEmojiFromIndex,
    updateEmojiInIndex,
    invalidateSearchIndex,
    search
  }
})
