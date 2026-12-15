import { type ShallowRef, type Ref } from 'vue'

import {
  decodeStorageValue,
  initializeStorageCodec,
  isCompactStorageKey
} from '@/utils/storage/emojiGroupCodec'
import { STORAGE_KEYS } from '@/utils/simpleStorage'
import * as storage from '@/utils/simpleStorage'
import type { EmojiGroup, AppSettings, Emoji } from '@/types/type'
import { normalizeImageUrl } from '@/utils/isImageUrl'
import { defaultSettings } from '@/types/defaultSettings'
import { getChromeAPI } from '@/utils/chrome'
import { createLogger } from '@/utils/logger'

interface StorageSyncOptions {
  groups: ShallowRef<EmojiGroup[]>
  settings: Ref<AppSettings>
  favorites: Ref<Set<string>>
  isSaving: Ref<boolean>
  isLoading: Ref<boolean>
  applyUngroupedAddition: (payload: { emoji: Emoji; group?: EmojiGroup }) => void
  onEmojiAdded?: (emoji: Emoji) => void
  onEmojiRemoved?: (emoji: Emoji) => void
  onEmojiUpdated?: (oldEmoji: Emoji, newEmoji: Emoji) => void
  onTagsAdded?: (tags: string[] | undefined) => void
  onTagsRemoved?: (tags: string[] | undefined) => void
}

export function useStorageSync({
  groups,
  settings,
  favorites,
  isSaving,
  isLoading,
  applyUngroupedAddition,
  onEmojiAdded,
  onEmojiRemoved,
  onEmojiUpdated,
  onTagsAdded,
  onTagsRemoved
}: StorageSyncOptions) {
  const log = createLogger('EmojiStore')

  // Listen for changes from other extension contexts (e.g., options page)
  let isUpdatingFromStorage = false
  // Track most recent external change timestamp to ignore stale events
  let lastExternalChangeTs = 0
  // Debounce timer to coalesce multiple rapid change events
  let externalChangeTimer: NodeJS.Timeout | null = null
  const EXTERNAL_CHANGE_DEBOUNCE_MS = 500
  // 合并防抖窗口内的全部变更键，避免后到的事件覆盖丢弃前序键
  let pendingExternalChanges: Record<string, chrome.storage.StorageChange> = {}
  // Flag to suppress storage change events when we're processing runtime messages
  let isProcessingRuntimeMessage = false
  let runtimeMessageListenerRegistered = false

  /**
   * 解码/读取单个分组变更（不直接替换 groups.value，由批量处理器一次性提交）
   */
  const resolveGroupChange = async (
    groupId: string,
    change: chrome.storage.StorageChange
  ): Promise<EmojiGroup | null> => {
    await initializeStorageCodec()
    // 尝试从 change payload 获取新数据
    let newGroup: EmojiGroup | null = null
    let decodeFailed = false
    if (groupId === 'favorites' && change?.newValue !== undefined) {
      newGroup = await storage.getEmojiGroup(groupId)
    } else if (change?.newValue !== undefined) {
      try {
        newGroup = decodeStorageValue(
          STORAGE_KEYS.GROUP_PREFIX + groupId,
          change.newValue
        ) as EmojiGroup | null
      } catch {
        decodeFailed = true
      }
    }

    // 仅在 payload 缺失（真正删除）或解码失败时回退到存储读取，
    // 避免合法的空分组数据触发冗余的 storage.get 调用
    if (!newGroup && (change?.newValue === undefined || decodeFailed)) {
      try {
        newGroup = await storage.getEmojiGroup(groupId)
      } catch {
        newGroup = null
      }
    }

    if (newGroup == null) {
      return null
    }

    // 规范化图片 URL
    try {
      if (typeof newGroup.icon === 'string') {
        newGroup.icon = normalizeImageUrl(newGroup.icon) || newGroup.icon
      }
      if (Array.isArray(newGroup.emojis)) {
        for (const e of newGroup.emojis) {
          if (e?.url) e.url = normalizeImageUrl(e.url) || e.url
          if (e?.displayUrl) e.displayUrl = normalizeImageUrl(e.displayUrl) || e.displayUrl
        }
      }
    } catch {
      // 忽略规范化错误
    }

    return newGroup
  }

  /**
   * 处理设置变更
   */
  const handleSettingsChange = async (change: chrome.storage.StorageChange) => {
    await initializeStorageCodec()
    const data = decodeStorageValue(STORAGE_KEYS.SETTINGS, change?.newValue)
    if (data && typeof data === 'object') {
      settings.value = { ...defaultSettings, ...data }
      log.info('Updated settings from external storage')
    }
  }

  /**
   * 处理收藏夹变更
   */
  const handleFavoritesChange = async (change: chrome.storage.StorageChange) => {
    await initializeStorageCodec()
    const data = decodeStorageValue(STORAGE_KEYS.FAVORITES, change?.newValue)
    if (Array.isArray(data)) {
      favorites.value = new Set(data)
      log.info('Updated favorites from external storage')
    }
  }

  /**
   * 处理分组索引变更（基于传入数组返回新数组，由批量处理器一次性提交）
   */
  const applyGroupIndexChange = async (
    currentGroups: EmojiGroup[]
  ): Promise<{ nextGroups: EmojiGroup[]; changed: boolean }> => {
    try {
      const index = await storage.getEmojiGroupIndex()
      log.info('Processing GROUP_INDEX change:', index)

      if (!Array.isArray(index) || !index.length) {
        return { nextGroups: currentGroups, changed: false }
      }

      const workingGroups = [...currentGroups]
      // 检查是否有新分组需要加载
      const existingIds = new Set(workingGroups.map(g => g.id))
      const newGroupEntries = index.filter(entry => !existingIds.has(entry.id))

      // 并行加载新分组
      if (newGroupEntries.length > 0) {
        log.info(
          'Loading new groups from index:',
          newGroupEntries.map(e => e.id)
        )
        const loaded = await Promise.all(
          newGroupEntries.map(async entry => {
            try {
              const newGroup = await storage.getEmojiGroup(entry.id)
              return newGroup ? { ...newGroup, order: entry.order } : null
            } catch {
              log.warn('Failed to load new group:', entry.id)
              return null
            }
          })
        )
        for (const group of loaded) {
          if (group) {
            workingGroups.push(group)
            log.info('Loaded new group:', group.id, 'emojis:', group.emojis?.length ?? 0)
          }
        }
      }

      // 按索引重新排序
      const orderMap = new Map(index.map((i: { id: string; order: number }) => [i.id, i.order]))
      workingGroups.sort((a, b) => {
        const oa = orderMap.get(a.id) ?? a.order ?? 0
        const ob = orderMap.get(b.id) ?? b.order ?? 0
        return oa - ob
      })
      const reordered = workingGroups.map((g, idx) => ({ ...g, order: idx }))
      log.info('Reordered groups from external group index')
      return { nextGroups: reordered, changed: true }
    } catch {
      return { nextGroups: currentGroups, changed: false }
    }
  }

  const hasIndexCallbacks = !!(
    onEmojiAdded ||
    onEmojiRemoved ||
    onEmojiUpdated ||
    onTagsAdded ||
    onTagsRemoved
  )

  const applyGroupDiff = (before?: EmojiGroup | null, after?: EmojiGroup | null) => {
    if (!hasIndexCallbacks) return

    const beforeEmojis = before?.emojis ?? []
    const afterEmojis = after?.emojis ?? []

    const beforeMap = new Map<string, Emoji>()
    for (const emoji of beforeEmojis) {
      if (emoji?.id) beforeMap.set(emoji.id, emoji)
    }

    const afterMap = new Map<string, Emoji>()
    for (const emoji of afterEmojis) {
      if (emoji?.id) afterMap.set(emoji.id, emoji)
    }

    for (const [id, emoji] of afterMap) {
      if (!beforeMap.has(id)) {
        onEmojiAdded?.(emoji)
        onTagsAdded?.(emoji.tags)
      }
    }

    for (const [id, emoji] of beforeMap) {
      if (!afterMap.has(id)) {
        onEmojiRemoved?.(emoji)
        onTagsRemoved?.(emoji.tags)
      }
    }

    for (const [id, afterEmoji] of afterMap) {
      const beforeEmoji = beforeMap.get(id)
      if (!beforeEmoji) continue

      const beforeTags = beforeEmoji.tags || []
      const afterTags = afterEmoji.tags || []
      const tagsChanged =
        beforeTags.length !== afterTags.length ||
        beforeTags.some((tag, index) => tag !== afterTags[index])
      const nameChanged = beforeEmoji.name !== afterEmoji.name
      const urlChanged =
        beforeEmoji.url !== afterEmoji.url || beforeEmoji.displayUrl !== afterEmoji.displayUrl
      const groupChanged = beforeEmoji.groupId !== afterEmoji.groupId

      if (tagsChanged) {
        onTagsRemoved?.(beforeEmoji.tags)
        onTagsAdded?.(afterEmoji.tags)
      }

      if (tagsChanged || nameChanged || urlChanged || groupChanged) {
        onEmojiUpdated?.(beforeEmoji, afterEmoji)
      }
    }
  }

  /**
   * 处理存储变更事件的分派器（合并所有分组变更后仅触发一次 shallowRef 替换）
   */
  const processStorageChanges = async (
    changes: { [key: string]: chrome.storage.StorageChange },
    keys: string[]
  ): Promise<void> => {
    const groupKeys = keys.filter(k => k.startsWith(STORAGE_KEYS.GROUP_PREFIX))
    const hasIndexChange = keys.includes(STORAGE_KEYS.GROUP_INDEX)

    const previousGroups = new Map<string, EmojiGroup | null>()
    if (hasIndexCallbacks && groupKeys.length > 0) {
      const byId = new Map(groups.value.map(g => [g.id, g]))
      for (const key of groupKeys) {
        const groupId = key.slice(STORAGE_KEYS.GROUP_PREFIX.length)
        previousGroups.set(groupId, byId.get(groupId) || null)
      }
    }

    // 并行解码所有变更的分组
    let nextGroups = groups.value
    let groupsMutated = false

    if (groupKeys.length > 0) {
      const resolvedEntries = await Promise.all(
        groupKeys.map(async key => {
          const groupId = key.slice(STORAGE_KEYS.GROUP_PREFIX.length)
          try {
            const updatedGroup = await resolveGroupChange(groupId, changes[key])
            return { groupId, updatedGroup, failed: false }
          } catch (err) {
            log.error('Error processing external key', key, err)
            return { groupId, updatedGroup: null, failed: true }
          }
        })
      )

      let workingGroups = [...groups.value]
      const indexById = new Map<string, number>()
      workingGroups.forEach((g, idx) => indexById.set(g.id, idx))

      for (const { groupId, updatedGroup, failed } of resolvedEntries) {
        if (failed) continue
        if (updatedGroup == null) {
          if (indexById.has(groupId)) {
            workingGroups = workingGroups.filter(g => g.id !== groupId)
            indexById.clear()
            workingGroups.forEach((g, idx) => indexById.set(g.id, idx))
            groupsMutated = true
            log.info('Removed group from store due to external change', groupId)
          }
        } else {
          const targetId = updatedGroup.id
          const existingIdx = indexById.get(targetId)
          if (existingIdx !== undefined) {
            workingGroups[existingIdx] = { ...workingGroups[existingIdx], ...updatedGroup }
            log.info('Updated group in-place from external change', targetId)
          } else {
            indexById.set(targetId, workingGroups.length)
            workingGroups.push(updatedGroup)
            log.info('Inserted new group from external change', targetId)
          }
          groupsMutated = true
        }
        applyGroupDiff(previousGroups.get(groupId) || null, updatedGroup)
      }

      if (groupsMutated) {
        nextGroups = workingGroups
      }
    }

    if (hasIndexChange) {
      const indexResult = await applyGroupIndexChange(nextGroups)
      if (indexResult.changed) {
        nextGroups = indexResult.nextGroups
        groupsMutated = true
      }
    }

    if (groupsMutated) {
      groups.value = nextGroups
    }

    // 处理设置与收藏夹变更
    for (const key of keys) {
      try {
        if (key === STORAGE_KEYS.SETTINGS) {
          await handleSettingsChange(changes[key])
        } else if (key === STORAGE_KEYS.FAVORITES) {
          await handleFavoritesChange(changes[key])
        }
      } catch (err) {
        log.error('Error processing external key', key, err)
      }
    }
  }

  const setupStorageListener = () => {
    // Note: The new storage system handles cross-context synchronization internally
    // We'll add a conservative listener for backward compatibility but only react
    // to relevant keys and to newer changes. This avoids frequent full reloads
    // when unrelated keys or older events are received.
    if (getChromeAPI()?.storage?.onChanged) {
      chrome.storage.onChanged.addListener(
        (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
          log.info('Storage change detected:', {
            areaName,
            keys: Object.keys(changes || {}),
            isSaving: isSaving.value,
            isLoading: isLoading.value,
            isUpdatingFromStorage,
            isProcessingRuntimeMessage
          })

          if (
            isSaving.value ||
            isLoading.value ||
            isUpdatingFromStorage ||
            isProcessingRuntimeMessage
          ) {
            log.info(
              'Ignoring storage change - save:',
              isSaving.value,
              'load:',
              isLoading.value,
              'updating:',
              isUpdatingFromStorage,
              'processingMsg:',
              isProcessingRuntimeMessage
            )
            return // Prevent loops
          }

          // Only care about local or sync storage area; ignore other areas
          if (areaName !== 'local' && areaName !== 'sync') return

          const changedKeys = Object.keys(changes || {})
          if (!changedKeys.length) return

          // Only consider changes to settings, favorites, group index or individual group keys
          const isRelevant = changedKeys.some(
            k =>
              k === STORAGE_KEYS.SETTINGS ||
              k === STORAGE_KEYS.FAVORITES ||
              k === STORAGE_KEYS.GROUP_INDEX ||
              k.startsWith(STORAGE_KEYS.GROUP_PREFIX)
          )

          if (!isRelevant) {
            log.info('Ignored storage change - irrelevant keys:', changedKeys)
            return
          }

          // Determine newest timestamp among incoming changes (storage values use {data, timestamp})
          let maxIncomingTs = 0
          for (const k of changedKeys) {
            try {
              const newVal = changes[k] && changes[k].newValue
              const ts =
                newVal && typeof newVal === 'object'
                  ? (newVal as { timestamp?: number }).timestamp || 0
                  : 0
              if (ts > maxIncomingTs) maxIncomingTs = ts
            } catch {
              // ignore parsing errors
            }
          }

          // If incoming changes are older or equal to the last processed one, skip
          if (
            !changedKeys.some(isCompactStorageKey) &&
            maxIncomingTs &&
            maxIncomingTs <= lastExternalChangeTs
          ) {
            log.info('Ignored storage change - older timestamp', {
              maxIncomingTs,
              lastExternalChangeTs
            })
            return
          }

          // Update tracked timestamp conservatively (use now if none provided)
          lastExternalChangeTs = maxIncomingTs || Date.now()

          // 合并防抖窗口内的所有相关变更，避免后到达的事件丢弃前序已排队的 key
          for (const key of changedKeys) {
            if (
              key === STORAGE_KEYS.SETTINGS ||
              key === STORAGE_KEYS.FAVORITES ||
              key === STORAGE_KEYS.GROUP_INDEX ||
              key.startsWith(STORAGE_KEYS.GROUP_PREFIX)
            ) {
              pendingExternalChanges[key] = changes[key]
            }
          }

          if (externalChangeTimer) clearTimeout(externalChangeTimer)
          externalChangeTimer = setTimeout(async () => {
            externalChangeTimer = null
            const capturedChanges = pendingExternalChanges
            pendingExternalChanges = {}
            const capturedKeys = Object.keys(capturedChanges)
            if (capturedKeys.length === 0) return

            isUpdatingFromStorage = true
            try {
              log.info('Applying external storage update - processing relevant keys', capturedKeys)
              await processStorageChanges(capturedChanges, capturedKeys)
            } catch (error) {
              log.error('Failed to process storage change', error)
            } finally {
              setTimeout(() => {
                isUpdatingFromStorage = false
                log.info('External storage processing completed')
              }, 200)
            }
          }, EXTERNAL_CHANGE_DEBOUNCE_MS)
        }
      )
    }

    // Register runtime message listener only once globally to prevent duplicate handlers
    if (!runtimeMessageListenerRegistered) {
      try {
        const chromeAPI = getChromeAPI()
        if (chromeAPI?.runtime?.onMessage) {
          chromeAPI.runtime.onMessage.addListener(
            (message: {
              type?: string
              payload?: {
                emoji: Emoji
                group?: EmojiGroup
                favoritesGroup?: EmojiGroup
                timestamp?: number
              }
            }) => {
              if (!message || typeof message !== 'object') return

              if (message.type === 'EMOJI_EXTENSION_UNGROUPED_ADDED') {
                // Set flag to suppress storage change events during message processing
                isProcessingRuntimeMessage = true
                try {
                  log.info('Processing EMOJI_EXTENSION_UNGROUPED_ADDED message')
                  if (message.payload) {
                    applyUngroupedAddition(message.payload)
                    // 显示通知：外部添加了表情
                    const emojiName = message.payload.emoji?.name || '表情'
                    const groupName = message.payload.group?.name || '未分组'
                    // 使用内置 notify 显示通知
                    import('@/content/utils/ui/notify')
                      .then(({ notify }) => {
                        notify(`已添加 "${emojiName}" 到 "${groupName}"`, 'success')
                      })
                      .catch(() => {
                        // 忽略通知失败
                      })
                  }
                } finally {
                  // Clear flag after a short delay to allow storage writes to complete
                  setTimeout(() => {
                    isProcessingRuntimeMessage = false
                  }, 1000)
                }
              }

              // 处理收藏夹更新通知
              if (message.type === 'FAVORITES_UPDATED') {
                isProcessingRuntimeMessage = true
                try {
                  log.info('Processing FAVORITES_UPDATED message')
                  if (message.payload && message.payload.favoritesGroup) {
                    // 更新本地收藏夹分组
                    const favoritesGroupIndex = groups.value.findIndex(g => g.id === 'favorites')
                    if (favoritesGroupIndex !== -1) {
                      // 使用数组替换确保 shallowRef 响应式更新
                      const updatedGroups = [...groups.value]
                      updatedGroups[favoritesGroupIndex] = message.payload.favoritesGroup
                      groups.value = updatedGroups
                      log.info('Updated favorites group from runtime message')
                      // 显示通知：收藏夹已更新
                      import('@/content/utils/ui/notify')
                        .then(({ notify }) => {
                          notify('收藏夹已更新', 'success')
                        })
                        .catch(() => {
                          // 忽略通知失败
                        })
                    }
                  }
                } finally {
                  setTimeout(() => {
                    isProcessingRuntimeMessage = false
                  }, 1000)
                }
              }
            }
          )
          runtimeMessageListenerRegistered = true
          log.info('Runtime message listener registered')
        }
      } catch (runtimeListenerError) {
        log.warn('Failed to register runtime listener', runtimeListenerError)
      }
    } else {
      log.info('Runtime message listener already registered, skipping')
    }
  }

  return {
    isUpdatingFromStorage: () => isUpdatingFromStorage,
    setupStorageListener
  }
}
