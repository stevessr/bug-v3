import { defineStore } from 'pinia'
import { ref, shallowRef, computed, watch, nextTick, onScopeDispose } from 'vue'

import type { SaveControl } from './core/types'
import { useSearchIndexStore } from './searchIndexStore'
import { useStorageSync } from './core/useStorageSync'
import { useFavoritesStore } from './favoritesStore'

import { normalizeImageUrl } from '@/utils/isImageUrl'
import * as storage from '@/utils/simpleStorage'
import { STORAGE_KEYS } from '@/utils/simpleStorage'
import type { Emoji, EmojiGroup, AppSettings } from '@/types/type'
import { loadPackagedDefaults } from '@/types/defaultEmojiGroups.loader'
import { defaultSettings } from '@/types/defaultSettings'
import { createLogger } from '@/utils/logger'
import { getChromeAPI } from '@/utils/chrome'
import { extractDiscourseUploadMetadata } from '@/utils/discourseUploadMetadata'

const log = createLogger('EmojiStore')

/** 常量定义 - 延迟时间（毫秒） */
const SEARCH_INDEX_DEBOUNCE_MS = 100
const SAVE_DEBOUNCE_MS = 100
const SYNC_SETTINGS_DEBOUNCE_MS = 300
const EMOJI_DEDUP_WINDOW_MS = 5000

export interface TagCountHooks {
  onTagsAdded?: (tags: string[] | undefined) => void
  onTagsRemoved?: (tags: string[] | undefined) => void
  invalidateTagCache?: () => void
}

/**
 * Lightweight core store used directly by Popup, Sidebar, and CachedImage so
 * they never pull in Options-only sub-stores (CRUD, groups, tags, CSS, cloud sync).
 */
export const useEmojiCoreStore = defineStore('emojiCore', () => {
  // --- State ---
  const groups = shallowRef<EmojiGroup[]>([])
  const archivedGroups = shallowRef<EmojiGroup[]>([])
  const settings = shallowRef<AppSettings>(defaultSettings)
  const favorites = ref<Set<string>>(new Set())
  const activeGroupId = ref<string>('nachoneko')
  const searchQuery = ref<string>('')
  const selectedTags = shallowRef<string[]>([])
  const isLoading = ref(true)
  const isSaving = ref(false)
  const hasLoadedOnce = ref(false)
  const isReadOnlyMode = ref(false)

  // Optional tag-count hooks registered by full useEmojiStore (Options surface).
  let tagHooks: TagCountHooks = {}
  const registerTagHooks = (hooks: TagCountHooks) => {
    tagHooks = hooks
  }

  const normalizeSettings = (value: AppSettings): AppSettings => {
    const { useIndexedDBForImages, ...rest } = value
    const normalized = { ...rest } as AppSettings
    if (!normalized.imageCacheStrategy) {
      normalized.imageCacheStrategy = useIndexedDBForImages === false ? 'force-source' : 'auto'
    }
    return normalized
  }

  // --- Dirty tracking for incremental batched persistence ---
  const dirtyGroupIds = new Set<string>()
  const deletedGroupIds = new Set<string>()
  let dirtySettings = false
  let dirtyFavorites = false
  let dirtyGroupIndex = false
  let forceFullSave = false
  let debouncedSaveTimer: ReturnType<typeof setTimeout> | null = null
  let isApplyingArchiveOp = false

  const setApplyingArchiveOp = (value: boolean) => {
    isApplyingArchiveOp = value
  }

  const hasDirtyChanges = () =>
    dirtyGroupIds.size > 0 ||
    deletedGroupIds.size > 0 ||
    dirtySettings ||
    dirtyFavorites ||
    dirtyGroupIndex

  const saveGroup = async (groupId: string): Promise<void> => {
    const group = groups.value.find(g => g.id === groupId)
    if (group) {
      try {
        await storage.setEmojiGroup(groupId, group)
        dirtyGroupIds.delete(groupId)
      } catch (err) {
        log.error('Failed to save group:', groupId, err)
        throw err
      }
    }
  }

  const saveSettings = async (): Promise<void> => {
    try {
      await storage.setSettings(settings.value)
      dirtySettings = false
    } catch (err) {
      log.error('Failed to save settings:', err)
      throw err
    }
  }

  const saveFavorites = async (): Promise<void> => {
    try {
      await storage.setFavorites(Array.from(favorites.value))
      dirtyFavorites = false
    } catch (err) {
      log.error('Failed to save favorites:', err)
      throw err
    }
  }

  let batchDepth = 0
  const pendingSave = ref(false)

  const markGroupDirty = (groupId: string): void => {
    if (!groupId) return
    deletedGroupIds.delete(groupId)
    dirtyGroupIds.add(groupId)
    if (batchDepth > 0) pendingSave.value = true
  }

  const markSettingsDirty = (): void => {
    dirtySettings = true
    if (batchDepth > 0) pendingSave.value = true
  }

  const markFavoritesDirty = (): void => {
    dirtyFavorites = true
    if (batchDepth > 0) pendingSave.value = true
  }

  const markGroupIndexDirty = (): void => {
    dirtyGroupIndex = true
    if (batchDepth > 0) pendingSave.value = true
  }

  const markGroupDeleted = (groupId: string) => {
    if (!groupId) return
    dirtyGroupIds.delete(groupId)
    deletedGroupIds.add(groupId)
    dirtyGroupIndex = true
    if (batchDepth > 0) pendingSave.value = true
  }

  const setReadOnlyMode = (value: boolean) => {
    isReadOnlyMode.value = value
    log.info('Read-only mode:', value ? 'enabled' : 'disabled')
  }

  // --- Computed ---
  const activeGroup = computed(
    () => groups.value.find(g => g.id === activeGroupId.value) || groups.value[0]
  )

  const searchIndexStore = useSearchIndexStore()

  let searchIndexTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleSearchIndexBuild = () => {
    if (!searchQuery.value.trim() || searchIndexStore.searchIndexValid) return
    if (searchIndexTimer) clearTimeout(searchIndexTimer)
    searchIndexTimer = setTimeout(() => {
      searchIndexTimer = null
      if (!searchIndexStore.searchIndexValid && groups.value.length > 0) {
        void searchIndexStore.buildSearchIndex(groups.value)
      }
    }, SEARCH_INDEX_DEBOUNCE_MS)
  }

  watch(
    [() => groups.value, () => searchQuery.value],
    () => {
      scheduleSearchIndexBuild()
    },
    { flush: 'post' }
  )

  const filteredEmojis = computed(() => {
    if (!activeGroup.value) return []

    let emojis = activeGroup.value.emojis || []

    if (selectedTags.value.length > 0) {
      const selectedTagSet = new Set(selectedTags.value)
      emojis = emojis.filter(
        emoji => emoji && emoji.tags && emoji.tags.some(tag => selectedTagSet.has(tag))
      )
    }

    if (searchQuery.value) {
      const query = searchQuery.value.trim()
      if (query) {
        const matchedIds = searchIndexStore.search(query)
        if (matchedIds) {
          emojis = emojis.filter(emoji => emoji && matchedIds.has(emoji.id))
        } else {
          const queryLower = query.toLowerCase()
          emojis = emojis.filter(emoji => {
            if (!emoji) return false
            if (emoji.name && emoji.name.toLowerCase().includes(queryLower)) return true
            if (emoji.tags) {
              for (const tag of emoji.tags) {
                if (tag.toLowerCase().includes(queryLower)) return true
              }
            }
            return false
          })
        }
      }
    }

    return emojis
  })

  const sortedGroups = computed(() => {
    const allGroups = [...groups.value]
    const favoritesGroup = allGroups.find(g => g.id === 'favorites')
    const otherGroups = allGroups
      .filter(g => g.id !== 'favorites')
      .sort((a, b) => a.order - b.order)

    return favoritesGroup ? [favoritesGroup, ...otherGroups] : otherGroups
  })

  const favoritesCount = computed(() => {
    const favoritesGroup = groups.value.find(g => g.id === 'favorites')
    return favoritesGroup?.emojis?.length || 0
  })

  // --- Save control (batching) ---
  const beginBatch = () => {
    batchDepth++
  }

  let _saveData: (() => Promise<void>) | null = null

  const endBatch = async () => {
    if (batchDepth > 0) batchDepth--
    if (
      batchDepth === 0 &&
      (pendingSave.value || hasDirtyChanges()) &&
      !isSaving.value &&
      !isLoading.value
    ) {
      pendingSave.value = false
      if (_saveData) await _saveData()
    }
  }

  const scheduleDebouncedSave = () => {
    if (debouncedSaveTimer) clearTimeout(debouncedSaveTimer)
    debouncedSaveTimer = setTimeout(() => {
      debouncedSaveTimer = null
      if (_saveData) void _saveData()
    }, SAVE_DEBOUNCE_MS)
  }

  const maybeSave = () => {
    if (isReadOnlyMode.value) {
      log.debug('maybeSave blocked - read-only mode active')
      return
    }
    if (isLoading.value || isSaving.value || batchDepth > 0) {
      pendingSave.value = true
      return
    }
    if (!hasDirtyChanges()) {
      forceFullSave = true
    }
    scheduleDebouncedSave()
  }

  const saveControl: SaveControl = {
    maybeSave,
    beginBatch,
    endBatch,
    saveData: async () => {
      if (_saveData) await _saveData()
    },
    onTagsAdded: tags => tagHooks.onTagsAdded?.(tags),
    onTagsRemoved: tags => tagHooks.onTagsRemoved?.(tags),
    invalidateTagCache: () => tagHooks.invalidateTagCache?.(),
    onEmojiAdded: emoji => searchIndexStore.addEmojiToIndex(emoji),
    onEmojiRemoved: emoji => searchIndexStore.removeEmojiFromIndex(emoji),
    onEmojiUpdated: (oldEmoji, newEmoji) => searchIndexStore.updateEmojiInIndex(oldEmoji, newEmoji),
    invalidateSearchIndex: () => searchIndexStore.invalidateSearchIndex(),
    markGroupDirty,
    markSettingsDirty,
    markFavoritesDirty,
    markGroupDeleted
  }

  const favoritesStore = useFavoritesStore({
    groups,
    favorites,
    isLoading,
    hasLoadedOnce,
    isReadOnlyMode,
    saveControl
  })

  // --- Load & Save ---
  const loadData = async () => {
    log.info('Starting loadData with new storage system')
    isLoading.value = true
    try {
      let [loadedGroups, loadedSettings, loadedFavorites] = await Promise.allSettled([
        storage.getAllEmojiGroups(),
        storage.getSettings(),
        storage.getFavorites()
      ])

      const initialGroupsData = loadedGroups.status === 'fulfilled' ? loadedGroups.value : null
      const initialSettingsData =
        loadedSettings.status === 'fulfilled' ? loadedSettings.value : null
      if (
        (!initialGroupsData || initialGroupsData.length === 0) &&
        (!initialSettingsData || Object.keys(initialSettingsData).length === 0)
      ) {
        log.info('Storage appears empty, attempting repair')
        await storage.repairEmptyStorage()
        ;[loadedGroups, loadedSettings, loadedFavorites] = await Promise.allSettled([
          storage.getAllEmojiGroups(),
          storage.getSettings(),
          storage.getFavorites()
        ])
      }

      const groupsData = loadedGroups.status === 'fulfilled' ? loadedGroups.value : null
      const settingsData = loadedSettings.status === 'fulfilled' ? loadedSettings.value : null
      const favoritesData = loadedFavorites.status === 'fulfilled' ? loadedFavorites.value : null

      if (loadedGroups.status === 'rejected') {
        log.error('Failed to load groups:', loadedGroups.reason)
      }
      if (loadedSettings.status === 'rejected') {
        log.error('Failed to load settings:', loadedSettings.reason)
      }
      if (loadedFavorites.status === 'rejected') {
        log.error('Failed to load favorites:', loadedFavorites.reason)
      }

      if (groupsData && groupsData.length > 0) {
        groups.value = groupsData
      } else {
        try {
          const packaged = await loadPackagedDefaults()
          groups.value =
            packaged && packaged.groups && packaged.groups.length > 0 ? packaged.groups : []
        } catch (e) {
          log.error('Failed to load default groups:', e)
          groups.value = []
        }
      }

      try {
        for (const g of groups.value) {
          if (!g) continue
          if (!Array.isArray(g.emojis)) g.emojis = []
          if (typeof g.icon === 'string') {
            g.icon = normalizeImageUrl(g.icon) || g.icon
          }
          for (const e of g.emojis) {
            if (e && typeof e.url === 'string') {
              e.url = normalizeImageUrl(e.url) || e.url
            }
            if (e && typeof e.displayUrl === 'string') {
              e.displayUrl = normalizeImageUrl(e.displayUrl) || e.displayUrl
            }
          }
        }
      } catch {
        // ignore normalization errors
      }

      if (!settingsData || Object.keys(settingsData).length === 0) {
        try {
          const packaged = await loadPackagedDefaults()
          settings.value = normalizeSettings({
            ...defaultSettings,
            ...(packaged?.settings || {})
          })
        } catch {
          settings.value = normalizeSettings({ ...defaultSettings })
        }
      } else {
        settings.value = normalizeSettings({ ...defaultSettings, ...settingsData })
      }

      if (
        settingsData &&
        Object.prototype.hasOwnProperty.call(settingsData, 'useIndexedDBForImages')
      ) {
        const legacyEnabled = (settingsData as any).useIndexedDBForImages !== false
        const needsStrategy = !Object.prototype.hasOwnProperty.call(
          settingsData,
          'imageCacheStrategy'
        )
        const migratedAt = settings.value.imageCacheMigratedAt
        settings.value = normalizeSettings({
          ...settings.value,
          ...(needsStrategy ? { imageCacheStrategy: legacyEnabled ? 'auto' : 'force-source' } : {}),
          imageCacheMigratedAt: migratedAt || Date.now()
        })
        try {
          await storage.setSettings(settings.value)
        } catch (error) {
          log.warn('Failed to persist settings during migration', error)
        }
      }

      favorites.value = new Set([
        ...(favoritesData || []),
        ...(groups.value.find(group => group.id === 'favorites')?.emojis || []).map(
          emoji => emoji.id
        )
      ])

      if (!groupsData || groupsData.length === 0) {
        storage.setAllEmojiGroups(groups.value).catch(error => {
          log.error('Failed to save default groups:', error)
        })
      }

      try {
        const missingSettings = !settingsData || Object.keys(settingsData).length === 0
        const missingUploadMenu = !(
          settingsData && Object.prototype.hasOwnProperty.call(settingsData, 'uploadMenuItems')
        )
        if (missingSettings || missingUploadMenu) {
          await storage.setSettings(settings.value)
        }
      } catch (error) {
        log.error('Failed to persist default/merged settings:', error)
      }

      activeGroupId.value = settings.value.defaultGroup || 'nachoneko'

      if (groups.value.length > 0) {
        hasLoadedOnce.value = true
      }

      // Skip loading archived groups from IndexedDB on read-only Popup/Sidebar surfaces.
      if (!isReadOnlyMode.value) {
        try {
          archivedGroups.value = await storage.getAllArchivedGroups()
        } catch (err) {
          log.error('Failed to load archived groups:', err)
          archivedGroups.value = []
        }
      }
    } catch (error) {
      const e = error as Error
      log.error('Failed to load initial data:', e?.stack || e)
      try {
        const packaged = await loadPackagedDefaults()
        groups.value =
          packaged && packaged.groups && packaged.groups.length > 0 ? packaged.groups : []
        settings.value = normalizeSettings({ ...defaultSettings, ...(packaged?.settings || {}) })
      } catch {
        groups.value = []
        settings.value = normalizeSettings({ ...defaultSettings })
      }
      favorites.value = new Set()
    } finally {
      isLoading.value = false
    }
  }

  let saveQueue: Promise<void> = Promise.resolve()
  const enqueueSave = (operation: () => Promise<void>): Promise<void> => {
    saveQueue = saveQueue.then(operation).catch(error => {
      log.error('Queue operation failed:', error)
    })
    return saveQueue
  }

  const saveData = async () => {
    if (debouncedSaveTimer) {
      clearTimeout(debouncedSaveTimer)
      debouncedSaveTimer = null
    }
    return enqueueSave(async () => {
      if (isReadOnlyMode.value) {
        log.debug('SaveData blocked - read-only mode active')
        return
      }
      if (isLoading.value || isSaving.value || batchDepth > 0) {
        pendingSave.value = true
        return
      }
      if (groups.value.length === 0 && !hasLoadedOnce.value) {
        log.warn(
          'SaveData blocked - groups array is empty and no successful load has occurred yet.'
        )
        return
      }

      isSaving.value = true
      try {
        await nextTick()

        const shouldWriteAll = forceFullSave || !hasDirtyChanges()
        const groupsToWrite = shouldWriteAll ? null : new Set(dirtyGroupIds)
        const groupsToDelete = Array.from(deletedGroupIds)
        const writeSettings = shouldWriteAll || dirtySettings
        const writeFavorites = shouldWriteAll || dirtyFavorites
        const writeIndex = shouldWriteAll || dirtyGroupIndex

        dirtyGroupIds.clear()
        deletedGroupIds.clear()
        dirtySettings = false
        dirtyFavorites = false
        dirtyGroupIndex = false
        forceFullSave = false

        const batchItems: Record<string, unknown> = {}

        if (writeIndex) {
          batchItems[STORAGE_KEYS.GROUP_INDEX] = groups.value.map((g, order) => ({
            id: g.id,
            order
          }))
        }
        if (writeSettings) {
          batchItems[STORAGE_KEYS.SETTINGS] = { ...settings.value, lastModified: Date.now() }
        }
        if (writeFavorites) {
          batchItems[STORAGE_KEYS.FAVORITES] = Array.from(favorites.value)
        }

        if (shouldWriteAll) {
          for (const group of groups.value) {
            batchItems[STORAGE_KEYS.GROUP_PREFIX + group.id] = group
          }
        } else if (groupsToWrite && groupsToWrite.size > 0) {
          for (const group of groups.value) {
            if (groupsToWrite.has(group.id)) {
              batchItems[STORAGE_KEYS.GROUP_PREFIX + group.id] = group
            }
          }
        }

        const writeKeys = Object.keys(batchItems)
        const ops: Array<Promise<void>> = []
        if (writeKeys.length > 0) {
          ops.push(storage.storageBatchSet(batchItems))
        }
        if (groupsToDelete.length > 0) {
          ops.push(
            storage.storageBatchRemove(
              groupsToDelete.map(groupId => STORAGE_KEYS.GROUP_PREFIX + groupId)
            )
          )
        }
        if (ops.length > 0) {
          await Promise.all(ops)
        }
      } catch (error) {
        const e = error as Error
        log.error('Failed to save data:', e?.stack || e)
      } finally {
        isSaving.value = false
        if (pendingSave.value || hasDirtyChanges()) {
          pendingSave.value = false
          scheduleDebouncedSave()
        }
      }
    })
  }

  _saveData = saveData

  // --- Settings Management ---
  let syncSettingsTimer: ReturnType<typeof setTimeout> | null = null

  const cleanupSyncSettingsTimer = () => {
    if (syncSettingsTimer) {
      clearTimeout(syncSettingsTimer)
      syncSettingsTimer = null
    }
  }

  onScopeDispose(() => {
    cleanupSyncSettingsTimer()
    if (searchIndexTimer) {
      clearTimeout(searchIndexTimer)
      searchIndexTimer = null
    }
    if (debouncedSaveTimer) {
      clearTimeout(debouncedSaveTimer)
      debouncedSaveTimer = null
    }
  })

  const syncSettingsToBackground = (newSettings?: Partial<AppSettings>) => {
    if (syncSettingsTimer) clearTimeout(syncSettingsTimer)
    syncSettingsTimer = setTimeout(() => {
      try {
        const chromeAPI = getChromeAPI()
        if (chromeAPI?.runtime?.sendMessage) {
          const payload: any = { type: 'SYNC_SETTINGS', settings: settings.value }
          if (newSettings) payload.updates = newSettings
          chromeAPI.runtime.sendMessage(payload)
        }
      } catch {
        // ignore
      }
      syncSettingsTimer = null
    }, SYNC_SETTINGS_DEBOUNCE_MS)
  }

  const updateSettings = (newSettings: Partial<AppSettings>) => {
    let hasChanges = false
    for (const key in newSettings) {
      if (Object.prototype.hasOwnProperty.call(newSettings, key)) {
        const typedKey = key as keyof AppSettings
        if (settings.value[typedKey] !== newSettings[typedKey]) {
          hasChanges = true
          break
        }
      }
    }
    if (!hasChanges) return

    settings.value = normalizeSettings({ ...settings.value, ...newSettings })
    markSettingsDirty()
    maybeSave()
    void syncSettingsToBackground(newSettings)
  }

  // --- Storage Sync ---
  const processedEmojiIds = new Set<string>()

  const applyUngroupedAddition = (payload: { emoji: Emoji; group?: EmojiGroup }) => {
    if (!payload || !payload.emoji) return

    const uploadMetadata = extractDiscourseUploadMetadata(
      payload.emoji.short_url,
      payload.emoji.short_path,
      payload.emoji.url
    )
    const emojiWithUploadMetadata: Emoji = {
      ...payload.emoji,
      ...uploadMetadata,
      short_url: uploadMetadata.short_url
    }

    const emojiKey = `${payload.emoji.id || ''}_${payload.emoji.url || ''}_${payload.emoji.addedAt || Date.now()}`
    if (processedEmojiIds.has(emojiKey)) return
    processedEmojiIds.add(emojiKey)
    setTimeout(() => {
      processedEmojiIds.delete(emojiKey)
    }, EMOJI_DEDUP_WINDOW_MS)

    const targetGroupId = payload.emoji.groupId || 'ungrouped'
    let targetGroup = groups.value.find(g => g.id === targetGroupId)

    if (!targetGroup) {
      targetGroup = {
        id: targetGroupId,
        name: payload.group?.name || '未分组',
        icon: payload.group?.icon || '📦',
        order: payload.group?.order ?? groups.value.length,
        emojis: []
      }
      groups.value = [...groups.value, targetGroup]
      markGroupDirty(targetGroupId)
    }

    const existingIndex = targetGroup.emojis.findIndex(
      e => e.id === emojiWithUploadMetadata.id || e.url === emojiWithUploadMetadata.url
    )
    if (existingIndex === -1) {
      targetGroup.emojis.push(emojiWithUploadMetadata)
      markGroupDirty(targetGroupId)
      if (emojiWithUploadMetadata.groupId === 'favorites') {
        favorites.value.add(emojiWithUploadMetadata.id)
        markFavoritesDirty()
      }
      if (!isSaving.value && !isLoading.value) maybeSave()
    } else {
      const existingEmoji = targetGroup.emojis[existingIndex]
      const metadataUpdates: Partial<Emoji> = {}
      if (
        emojiWithUploadMetadata.short_url &&
        emojiWithUploadMetadata.short_url !== existingEmoji.short_url
      ) {
        metadataUpdates.short_url = emojiWithUploadMetadata.short_url
      }
      if (Object.keys(metadataUpdates).length > 0) {
        const updatedGroup: EmojiGroup = {
          ...targetGroup,
          emojis: [
            ...targetGroup.emojis.slice(0, existingIndex),
            { ...existingEmoji, ...metadataUpdates },
            ...targetGroup.emojis.slice(existingIndex + 1)
          ]
        }
        groups.value = groups.value.map(group =>
          group.id === targetGroupId ? updatedGroup : group
        )
        markGroupDirty(targetGroupId)
        if (!isSaving.value && !isLoading.value) maybeSave()
      }
    }
  }

  const { isUpdatingFromStorage, setupStorageListener } = useStorageSync({
    groups,
    settings,
    favorites,
    isSaving,
    isLoading,
    applyUngroupedAddition,
    onEmojiAdded: emoji => searchIndexStore.addEmojiToIndex(emoji),
    onEmojiRemoved: emoji => searchIndexStore.removeEmojiFromIndex(emoji),
    onEmojiUpdated: (oldEmoji, newEmoji) => searchIndexStore.updateEmojiInIndex(oldEmoji, newEmoji),
    onTagsAdded: tags => tagHooks.onTagsAdded?.(tags),
    onTagsRemoved: tags => tagHooks.onTagsRemoved?.(tags)
  })

  setupStorageListener()

  watch(
    () => groups.value.length,
    () => {
      if (
        !isLoading.value &&
        !isUpdatingFromStorage() &&
        !isApplyingArchiveOp &&
        hasLoadedOnce.value &&
        !isReadOnlyMode.value
      ) {
        markGroupIndexDirty()
      }
    },
    { flush: 'sync' }
  )

  return {
    // State
    groups,
    archivedGroups,
    settings,
    favorites,
    activeGroupId,
    searchQuery,
    selectedTags,
    isLoading,
    isSaving,
    hasLoadedOnce,
    isReadOnlyMode,

    // Computed
    activeGroup,
    filteredEmojis,
    sortedGroups,
    favoritesCount,

    // Actions
    loadData,
    saveData,
    saveGroup,
    saveSettings,
    saveFavorites,
    setReadOnlyMode,
    updateSettings,
    beginBatch,
    endBatch,
    maybeSave,
    addToFavorites: favoritesStore.addToFavorites,
    getFavoriteEmojis: favoritesStore.getFavoriteEmojis,
    toggleFavorite: favoritesStore.toggleFavorite,
    clearAllFavorites: favoritesStore.clearAllFavorites,

    // Internal extension hooks for full useEmojiStore
    registerTagHooks,
    markGroupDirty,
    markSettingsDirty,
    markFavoritesDirty,
    markGroupIndexDirty,
    markGroupDeleted,
    setApplyingArchiveOp,
    normalizeSettings,
    saveControl,
    searchIndexStore,
    favoritesStore,
    isUpdatingFromStorage
  }
})
