import { defineStore, storeToRefs } from 'pinia'
import { computed, type Ref } from 'vue'

import { useEmojiCoreStore } from './emojiCoreStore'
import { useTagCountStore } from './tagCountStore'

import { useGroupStore, useEmojiCrudStore, useTagStore, useSyncStore, useCssStore } from './index'

import { resolveFavoriteGroup } from '@/utils/favoriteReferences'
import * as storage from '@/utils/simpleStorage'
import type { Emoji, EmojiGroup, AppSettings } from '@/types/type'
import { createLogger } from '@/utils/logger'
import { resolveImageCacheStrategy } from '@/utils/imageCachePolicy'
import { extractDiscourseUploadMetadata } from '@/utils/discourseUploadMetadata'

const log = createLogger('EmojiStore')

export const useEmojiStore = defineStore('emojiExtension', () => {
  const core = useEmojiCoreStore()
  const {
    groups,
    archivedGroups,
    settings,
    favorites,
    activeGroupId,
    searchQuery,
    selectedTags,
    isLoading,
    isSaving,
    isReadOnlyMode
  } = storeToRefs(core)

  const tagCountStore = useTagCountStore()
  core.registerTagHooks({
    onTagsAdded: tags => tagCountStore.incrementTagCounts(tags),
    onTagsRemoved: tags => tagCountStore.decrementTagCounts(tags),
    invalidateTagCache: () => tagCountStore.invalidateTagCache()
  })

  // Note: storeToRefs preserves the underlying shallow/deep refs created in emojiCoreStore.
  const saveControl = core.saveControl
  const searchIndexStore = core.searchIndexStore
  const favoritesStore = core.favoritesStore

  const groupStore = useGroupStore({
    groups: groups as unknown as Ref<EmojiGroup[]>,
    activeGroupId,
    saveControl
  })

  const emojiCrudStore = useEmojiCrudStore({
    groups: groups as unknown as Ref<EmojiGroup[]>,
    favorites,
    saveControl
  })

  const tagStore = useTagStore({
    groups: groups as unknown as Ref<EmojiGroup[]>,
    selectedTags: selectedTags as unknown as Ref<string[]>,
    saveControl
  })

  const syncStore = useSyncStore({
    groups: groups as unknown as Ref<EmojiGroup[]>,
    settings,
    favorites
  })

  const cssStore = useCssStore({
    settings,
    saveControl
  })

  const allTags = computed(() => {
    if (!tagCountStore.tagCacheValid) {
      tagCountStore.rebuildTagCounts(groups.value)
    }
    return tagCountStore.allTags
  })

  const loadData = async () => {
    await syncStore.initializeSync()
    await core.loadData()
  }

  // --- Local Emoji Operations (not delegated) ---
  const updateEmojiNames = (nameUpdates: Record<string, string>) => {
    core.beginBatch()
    try {
      let updatedAny = false
      const nextGroups = groups.value.map(group => {
        const emojis = group.emojis || []
        let groupModified = false
        const nextEmojis = emojis.map(emoji => {
          if (emoji && nameUpdates[emoji.id] && emoji.name !== nameUpdates[emoji.id]) {
            groupModified = true
            return { ...emoji, name: nameUpdates[emoji.id] }
          }
          return emoji
        })
        if (groupModified) {
          updatedAny = true
          core.markGroupDirty(group.id)
          return { ...group, emojis: nextEmojis }
        }
        return group
      })
      if (updatedAny) {
        groups.value = nextGroups
        searchIndexStore.invalidateSearchIndex()
      }
      log.info('updateEmojiNames', { count: Object.keys(nameUpdates).length })
    } finally {
      void core.endBatch()
    }
  }

  const removeEmojiFromGroup = (groupId: string, index: number) => {
    const groupIndex = groups.value.findIndex(g => g.id === groupId)
    if (groupIndex === -1) return

    const storedGroup = groups.value[groupIndex]
    const group =
      groupId === 'favorites' ? resolveFavoriteGroup(storedGroup, groups.value) : storedGroup
    const emojis = group?.emojis || []
    if (index >= 0 && index < emojis.length) {
      const emoji = emojis[index]
      if (!emoji) return

      const newGroup = {
        ...group,
        emojis: [...emojis.slice(0, index), ...emojis.slice(index + 1)]
      }
      groups.value = [
        ...groups.value.slice(0, groupIndex),
        newGroup,
        ...groups.value.slice(groupIndex + 1)
      ]

      core.markGroupDirty(groupId)
      searchIndexStore.removeEmojiFromIndex(emoji)
      if (emoji.tags && emoji.tags.length > 0) {
        tagCountStore.decrementTagCounts(emoji.tags)
      }
      if (favorites.value.has(emoji.id)) {
        core.markFavoritesDirty()
      }
      favorites.value.delete(emoji.id)
      log.info('removeEmojiFromGroup', { groupId, index, id: emoji.id })
      core.maybeSave()
    }
  }

  const findDuplicatesAcrossGroups = async (
    similarityThreshold = 10,
    onProgress?: (progress: {
      total: number
      processed: number
      group: string
      emojiName: string
      groupTotal: number
      groupProcessed: number
    }) => void
  ) => {
    const { findDuplicatesAcrossGroups: findDuplicates } =
      await import('@/services/duplicateDetectionService')
    return findDuplicates(groups.value, { similarityThreshold, onProgress })
  }

  const updateEmojiInGroup = (groupId: string, index: number, updatedEmoji: Partial<Emoji>) => {
    const groupIndex = groups.value.findIndex(g => g.id === groupId)
    if (groupIndex === -1) return

    const group = groups.value[groupIndex]
    const emojis = group?.emojis || []
    if (index < 0 || index >= emojis.length) return

    const currentEmoji = emojis[index]
    if (!currentEmoji) return

    const newEmoji = { ...currentEmoji, ...updatedEmoji }
    const newGroup = {
      ...group,
      emojis: [...emojis.slice(0, index), newEmoji, ...emojis.slice(index + 1)]
    }

    groups.value = [
      ...groups.value.slice(0, groupIndex),
      newGroup,
      ...groups.value.slice(groupIndex + 1)
    ]

    searchIndexStore.updateEmojiInIndex(currentEmoji, newEmoji)
    if (updatedEmoji.tags !== undefined) {
      if (currentEmoji.tags && currentEmoji.tags.length > 0) {
        tagCountStore.decrementTagCounts(currentEmoji.tags)
      }
      if (newEmoji.tags && newEmoji.tags.length > 0) {
        tagCountStore.incrementTagCounts(newEmoji.tags)
      }
    }

    log.info('updateEmojiInGroup', { groupId, index, id: currentEmoji.id })
    core.markGroupDirty(groupId)
    core.maybeSave()
  }

  const addEmojiFromWeb = (emojiData: {
    name: string
    url: string
    short_url?: string
    short_path?: string
    width?: number
    height?: number
  }) => {
    const ungroupedGroup = groups.value.find(g => g.id === 'ungrouped')
    if (ungroupedGroup) {
      if (!Array.isArray(ungroupedGroup.emojis)) {
        ungroupedGroup.emojis = []
      }
      const uploadMetadata = extractDiscourseUploadMetadata(
        emojiData.short_url,
        emojiData.short_path,
        emojiData.url
      )
      const newEmoji: Emoji = {
        id: `emoji-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        packet: Date.now(),
        name: emojiData.name,
        url: emojiData.url,
        ...uploadMetadata,
        ...(typeof emojiData.width === 'number' ? { width: emojiData.width } : {}),
        ...(typeof emojiData.height === 'number' ? { height: emojiData.height } : {}),
        groupId: 'ungrouped'
      }
      ungroupedGroup.emojis.push(newEmoji)
      log.info('addEmojiFromWeb', { id: newEmoji.id, name: newEmoji.name })
      core.markGroupDirty('ungrouped')
      core.maybeSave()
      return newEmoji
    }
  }

  const updateUseIndexedDBForImages = (value: boolean) => {
    const current = resolveImageCacheStrategy(settings.value) !== 'force-source'
    if (current !== value) {
      core.updateSettings({
        imageCacheStrategy: value ? 'auto' : 'force-source'
      })
      log.info('updateUseIndexedDBForImages', { value })
    }
  }

  const exportConfiguration = () => {
    return {
      groups: groups.value,
      settings: settings.value,
      favorites: Array.from(favorites.value),
      exportDate: new Date().toISOString(),
      version: '3.0'
    }
  }

  const importConfiguration = (config: {
    groups?: EmojiGroup[]
    settings?: Partial<AppSettings>
    favorites?: string[]
    version?: string
    exportDate?: string
  }) => {
    try {
      core.beginBatch()

      if (Array.isArray(config?.groups)) {
        const existingGroups = new Map(groups.value.map(g => [g.id, g]))
        const mergedGroups: EmojiGroup[] = []

        for (const incoming of config.groups as EmojiGroup[]) {
          if (!incoming || typeof incoming !== 'object') continue
          const targetId =
            incoming.id || `group-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          const current = existingGroups.get(targetId)

          if (current) {
            const existingEmojiIds = new Set(current.emojis.map(e => e.id || e.url))
            const mergedEmojis = [...current.emojis]

            for (const incomingEmoji of incoming.emojis || []) {
              if (!incomingEmoji || typeof incomingEmoji !== 'object') continue
              const dedupeKey = incomingEmoji.id || incomingEmoji.url
              if (!dedupeKey || existingEmojiIds.has(dedupeKey)) continue
              existingEmojiIds.add(dedupeKey)
              mergedEmojis.push({
                ...incomingEmoji,
                groupId: targetId,
                id:
                  incomingEmoji.id ||
                  `emoji-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
              })
            }

            mergedGroups.push({ ...current, ...incoming, id: targetId, emojis: mergedEmojis })
            existingGroups.delete(targetId)
          } else {
            mergedGroups.push({
              ...incoming,
              id: targetId,
              emojis: (incoming.emojis || []).map(emoji => ({
                ...emoji,
                groupId: targetId,
                id: emoji.id || `emoji-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
              }))
            })
          }
          core.markGroupDirty(targetId)
        }

        mergedGroups.push(...existingGroups.values())
        groups.value = mergedGroups
        core.markGroupIndexDirty()
      }

      if (config?.settings && typeof config.settings === 'object') {
        settings.value = { ...settings.value, ...config.settings }
        core.markSettingsDirty()
      }

      if (Array.isArray(config?.favorites)) {
        favorites.value = new Set([...favorites.value, ...config.favorites])
        core.markFavoritesDirty()
      }

      log.info('importConfiguration merged', {
        importedGroups: config.groups?.length || 0
      })
    } finally {
      core.endBatch().catch(() => {
        /* ignore */
      })
    }
  }

  const resetToDefaults = async () => {
    await storage.resetToDefaults()
    await loadData()
  }

  const forceSync = async () => {
    try {
      await storage.backupToSync(groups.value, settings.value, Array.from(favorites.value))
      return true
    } catch (error) {
      log.error('Failed to sync to chrome:', error)
      return false
    }
  }

  // --- 归档功能 ---
  const archiveGroup = async (groupId: string) => {
    const group = groups.value.find(g => g.id === groupId)
    if (!group) {
      log.error('archiveGroup: group not found', groupId)
      return
    }

    try {
      await storage.archiveGroup(group)
      core.setApplyingArchiveOp(true)
      try {
        groups.value = groups.value.filter(g => g.id !== groupId)
        archivedGroups.value = [...archivedGroups.value.filter(g => g.id !== groupId), group]
      } finally {
        core.setApplyingArchiveOp(false)
      }
      log.info('Group archived:', groupId)
    } catch (err) {
      log.error('Failed to archive group:', err)
      throw err
    }
  }

  const unarchiveGroup = async (groupId: string) => {
    try {
      const group = await storage.unarchiveGroup(groupId)
      if (group) {
        core.setApplyingArchiveOp(true)
        try {
          archivedGroups.value = archivedGroups.value.filter(g => g.id !== groupId)
          groups.value = [...groups.value.filter(g => g.id !== groupId), group]
        } finally {
          core.setApplyingArchiveOp(false)
        }
        log.info('Group unarchived:', groupId)
      }
    } catch (err) {
      log.error('Failed to unarchive group:', err)
      throw err
    }
  }

  const deleteArchivedGroup = async (groupId: string) => {
    try {
      await storage.deleteArchivedGroup(groupId)
      archivedGroups.value = archivedGroups.value.filter(g => g.id !== groupId)
      log.info('Archived group deleted:', groupId)
    } catch (err) {
      log.error('Failed to delete archived group:', err)
      throw err
    }
  }

  const refreshArchivedGroups = async () => {
    try {
      archivedGroups.value = await storage.getAllArchivedGroups()
    } catch (err) {
      log.error('Failed to refresh archived groups:', err)
    }
  }

  return {
    // State
    groups,
    archivedGroups,
    settings,
    activeGroupId,
    searchQuery,
    isLoading,
    isSaving,
    favorites,
    isReadOnlyMode,

    // Computed
    activeGroup: groupStore.activeGroup,
    filteredEmojis: computed(() => core.filteredEmojis),
    sortedGroups: computed(() => core.sortedGroups),
    favoritesCount: computed(() => core.favoritesCount),

    // Actions
    loadData,
    saveData: core.saveData,
    saveGroup: core.saveGroup,
    saveSettings: core.saveSettings,
    saveFavorites: core.saveFavorites,
    setReadOnlyMode: core.setReadOnlyMode,
    // Group operations
    createGroup: groupStore.createGroup,
    createGroupWithoutSave: groupStore.createGroupWithoutSave,
    updateGroup: groupStore.updateGroup,
    deleteGroup: groupStore.deleteGroup,
    reorderGroups: groupStore.reorderGroups,
    // Emoji operations
    addEmoji: emojiCrudStore.addEmoji,
    addEmojiWithoutSave: emojiCrudStore.addEmojiWithoutSave,
    updateEmoji: emojiCrudStore.updateEmoji,
    updateEmojiNames,
    rewriteEmojiUrls: emojiCrudStore.rewriteEmojiUrls,
    deleteEmoji: emojiCrudStore.deleteEmoji,
    moveEmoji: emojiCrudStore.moveEmoji,
    removeEmojiFromGroup,
    updateEmojiInGroup,
    // Favorites
    addToFavorites: favoritesStore.addToFavorites,
    getFavoriteEmojis: favoritesStore.getFavoriteEmojis,
    toggleFavorite: favoritesStore.toggleFavorite,
    clearAllFavorites: favoritesStore.clearAllFavorites,
    findEmojiById: emojiCrudStore.findEmoji,
    updateSettings: core.updateSettings,
    updateUseIndexedDBForImages,
    exportConfiguration,
    importConfiguration,
    resetToDefaults,
    forceSync,
    // Dedupe operations
    dedupeGroup: emojiCrudStore.dedupeGroup,
    dedupeGroupByName: emojiCrudStore.dedupeGroupByName,
    findDuplicatesAcrossGroups,
    removeDuplicatesAcrossGroups: emojiCrudStore.removeDuplicatesAcrossGroups,
    clearAllPerceptualHashes: emojiCrudStore.clearAllPerceptualHashes,
    resolveEmojiReference: emojiCrudStore.resolveEmojiReference,
    // Batching helpers
    beginBatch: core.beginBatch,
    endBatch: core.endBatch,
    maybeSave: core.maybeSave,
    // One-click add from web
    addEmojiFromWeb,
    // Cloudflare sync methods
    initializeSync: syncStore.initializeSync,
    saveSyncConfig: syncStore.saveSyncConfig,
    loadSyncConfig: syncStore.loadSyncConfig,
    testSyncConnection: syncStore.testSyncConnection,
    syncToCloudflare: syncStore.syncToCloudflare,
    previewCloudData: syncStore.previewCloudData,
    previewCloudConfig: syncStore.previewCloudConfig,
    loadGroupDetails: syncStore.loadGroupDetails,
    pushToCloudflare: syncStore.pushToCloudflare,
    pullFromCloudflare: syncStore.pullFromCloudflare,
    isSyncConfigured: syncStore.isSyncConfigured,
    // CSS Block Management
    getCustomCssBlocks: cssStore.getCustomCssBlocks,
    saveCustomCssBlock: cssStore.saveCustomCssBlock,
    deleteCustomCssBlock: cssStore.deleteCustomCssBlock,
    toggleCustomCssBlock: cssStore.toggleCustomCssBlock,
    getCombinedCustomCss: cssStore.getCombinedCustomCss,
    // Tag Management
    allTags,
    selectedTags,
    addTagToEmoji: tagStore.addTagToEmoji,
    removeTagFromEmoji: tagStore.removeTagFromEmoji,
    setEmojiTags: tagStore.setEmojiTags,
    addTagToMultipleEmojis: tagStore.addTagToMultipleEmojis,
    removeTagFromMultipleEmojis: tagStore.removeTagFromMultipleEmojis,
    getEmojiTags: tagStore.getEmojiTags,
    findEmojisByTag: tagStore.findEmojisByTag,
    setSelectedTags: tagStore.setSelectedTags,
    toggleTagFilter: tagStore.toggleTagFilter,
    clearTagFilters: tagStore.clearTagFilters,
    // Archive Management
    archiveGroup,
    unarchiveGroup,
    deleteArchivedGroup,
    refreshArchivedGroups
  }
})
