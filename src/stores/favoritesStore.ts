/**
 * Favorites Store
 * Handles favorites management including add, remove, usage tracking
 */

import type { Ref } from 'vue'

import type { SaveControl } from './core/types'

import type { Emoji, EmojiGroup } from '@/types/type'
import * as storage from '@/utils/simpleStorage'
import { STORAGE_KEYS } from '@/utils/simpleStorage'
import { createLogger } from '@/utils/logger'
import { recordFavoriteUse, resolveFavoriteGroup } from '@/utils/favoriteReferences'

export interface FavoritesStoreOptions {
  groups: Ref<EmojiGroup[]>
  favorites: Ref<Set<string>>
  isLoading: Ref<boolean>
  hasLoadedOnce: Ref<boolean>
  isReadOnlyMode: Ref<boolean>
  saveControl: SaveControl
}

/**
 * Ensure favorites group exists and return it
 */
function ensureFavoritesGroup(groups: Ref<EmojiGroup[]>): EmojiGroup {
  let favoritesGroup = groups.value.find(g => g.id === 'favorites')

  if (!favoritesGroup) {
    favoritesGroup = {
      id: 'favorites',
      name: '常用表情',
      icon: '⭐',
      order: 0,
      emojis: []
    } as EmojiGroup
    // 使用数组替换以触发 shallowRef 响应式更新
    groups.value = [favoritesGroup, ...groups.value]
  }

  if (!Array.isArray(favoritesGroup.emojis)) {
    favoritesGroup.emojis = []
  }

  return favoritesGroup
}

export function useFavoritesStore(options: FavoritesStoreOptions) {
  const { groups, favorites, isLoading, hasLoadedOnce, isReadOnlyMode, saveControl } = options
  const log = createLogger('FavoritesStore')

  // --- Save Operations ---

  /**
   * Save only the favorites group (for read-only mode in popup/sidebar)
   */
  const saveFavoritesOnly = async (): Promise<void> => {
    if (!hasLoadedOnce.value) {
      log.warn('saveFavoritesOnly blocked - data not loaded yet')
      return
    }

    if (isLoading.value) {
      log.warn('saveFavoritesOnly blocked - still loading')
      return
    }

    const favoritesGroup = ensureFavoritesGroup(groups)

    try {
      // Ensure favorites group is in the index
      const currentIndex = await storage.getEmojiGroupIndex()
      const favoritesInIndex = currentIndex.some(entry => entry.id === 'favorites')

      // 优化：将 favorites 分组、favorites ID 列表与必要时的索引更新合并为单次批量写入
      const favoriteIds = favoritesGroup.emojis.reduce((acc, e) => {
        if (e.id) acc.push(e.id)
        return acc
      }, [] as string[])

      const batchItems: Record<string, unknown> = {
        [STORAGE_KEYS.GROUP_PREFIX + favoritesGroup.id]: favoritesGroup,
        [STORAGE_KEYS.FAVORITES]: favoriteIds
      }

      if (!favoritesInIndex) {
        batchItems[STORAGE_KEYS.GROUP_INDEX] = [
          { id: 'favorites', order: 0 },
          ...currentIndex.map((e, i) => ({ ...e, order: i + 1 }))
        ]
      }

      await storage.storageBatchSet(batchItems)
    } catch (error) {
      log.error('Failed to save favorites:', error)
    }
  }

  // --- Favorites Operations ---

  /**
   * Add an emoji to favorites with usage tracking
   */
  const addToFavorites = async (emoji: Emoji): Promise<void> => {
    if (!hasLoadedOnce.value || isLoading.value) {
      log.warn('addToFavorites blocked - data not ready')
      return
    }

    const favoritesGroup = recordFavoriteUse(ensureFavoritesGroup(groups), emoji, groups.value)
    groups.value = groups.value.map(group => (group.id === 'favorites' ? favoritesGroup : group))
    favorites.value = new Set(favoritesGroup.emojis.map(item => item.id))

    if (isReadOnlyMode.value) {
      await saveFavoritesOnly()
    } else {
      // Mark favorites as dirty for incremental save
      saveControl.markFavoritesDirty?.()
      // Also mark the favorites group as dirty since we modified it
      saveControl.markGroupDirty?.('favorites')
      saveControl.maybeSave()
    }
  }

  /**
   * Toggle favorite status for an emoji
   */
  const toggleFavorite = (emojiId: string): void => {
    if (favorites.value.has(emojiId)) {
      favorites.value.delete(emojiId)
    } else {
      favorites.value.add(emojiId)
    }
    // Mark favorites as dirty for incremental save
    saveControl.markFavoritesDirty?.()
    saveControl.maybeSave()
  }

  /**
   * Remove an emoji from favorites
   */
  const removeFromFavorites = (emojiId: string): void => {
    const favoritesGroup = groups.value.find(g => g.id === 'favorites')
    if (!favoritesGroup) return

    const index = favoritesGroup.emojis.findIndex(e => e.id === emojiId)
    if (index !== -1) {
      favoritesGroup.emojis.splice(index, 1)
      favorites.value.delete(emojiId)
      // Mark favorites as dirty for incremental save
      saveControl.markFavoritesDirty?.()
      // Also mark the favorites group as dirty since we modified it
      saveControl.markGroupDirty?.('favorites')
      saveControl.maybeSave()
    }
  }

  /**
   * Clear all favorites
   */
  const clearAllFavorites = (): void => {
    const favoritesGroup = groups.value.find(g => g.id === 'favorites')
    if (!favoritesGroup) {
      log.warn('Favorites group not found')
      return
    }

    favoritesGroup.emojis = []
    try {
      favorites.value.clear()
    } catch {
      favorites.value = new Set()
    }

    // Mark favorites as dirty for incremental save
    saveControl.markFavoritesDirty?.()
    // Also mark the favorites group as dirty since we modified it
    saveControl.markGroupDirty?.('favorites')
    saveControl.maybeSave()
  }

  /**
   * Check if an emoji is in favorites
   */
  const isFavorite = (emojiId: string): boolean => {
    return favorites.value.has(emojiId)
  }

  /**
   * Get favorites group
   */
  const getFavoritesGroup = (): EmojiGroup | undefined => {
    return groups.value.find(g => g.id === 'favorites')
  }

  /**
   * Get favorite emojis sorted by usage
   */
  const getFavoriteEmojis = (): Emoji[] => {
    const favoritesGroup = groups.value.find(g => g.id === 'favorites')
    if (!favoritesGroup?.emojis) return []
    return resolveFavoriteGroup(favoritesGroup, groups.value).emojis
  }

  /**
   * Get favorites count
   */
  const favoritesCount = (): number => {
    const favoritesGroup = groups.value.find(g => g.id === 'favorites')
    return favoritesGroup?.emojis?.length || 0
  }

  return {
    // Save
    saveFavoritesOnly,

    // Favorites operations
    addToFavorites,
    toggleFavorite,
    removeFromFavorites,
    clearAllFavorites,

    // Queries
    isFavorite,
    getFavoritesGroup,
    getFavoriteEmojis,
    favoritesCount
  }
}

export type FavoritesStore = ReturnType<typeof useFavoritesStore>
