import { getChromeAPI } from '../utils/main'

import type { AppSettings } from '@/types/type'

const SCHEDULED_LIKES_ALARM_NAME = 'scheduled-likes-check'
const SCHEDULED_BROWSE_ALARM_NAME = 'scheduled-browse-check'

let likesModulePromise: Promise<typeof import('./scheduledLikes')> | null = null
let browseModulePromise: Promise<typeof import('./scheduledBrowse')> | null = null

function loadScheduledLikes() {
  if (!likesModulePromise) {
    likesModulePromise = import('./scheduledLikes').catch(error => {
      likesModulePromise = null
      throw error
    })
  }
  return likesModulePromise
}

function loadScheduledBrowse() {
  if (!browseModulePromise) {
    browseModulePromise = import('./scheduledBrowse').catch(error => {
      browseModulePromise = null
      throw error
    })
  }
  return browseModulePromise
}

async function readAppSettingsFlag(
  key: 'enableScheduledLikes' | 'enableScheduledBrowse'
): Promise<boolean> {
  const chromeAPI = getChromeAPI()
  try {
    const raw = await chromeAPI?.storage?.local?.get('appSettings')
    const wrapper = raw?.['appSettings'] as { data?: AppSettings } | AppSettings | undefined
    const settings =
      wrapper && typeof wrapper === 'object' && 'data' in wrapper ? wrapper.data : wrapper
    return Boolean((settings as AppSettings | undefined)?.[key])
  } catch {
    return false
  }
}

export function setupScheduledTasks(): void {
  const chromeAPI = getChromeAPI()
  if (!chromeAPI?.alarms) return

  chromeAPI.alarms.onAlarm.addListener((alarm: chrome.alarms.Alarm) => {
    if (alarm.name === SCHEDULED_LIKES_ALARM_NAME) {
      void loadScheduledLikes()
        .then(mod => mod.triggerScheduledLikesCheck())
        .catch(error => console.error('[ScheduledLikes] Alarm execution failed:', error))
    } else if (alarm.name === SCHEDULED_BROWSE_ALARM_NAME) {
      void loadScheduledBrowse()
        .then(mod => mod.triggerScheduledBrowseCheck())
        .catch(error => console.error('[ScheduledBrowse] Alarm execution failed:', error))
    }
  })

  chromeAPI.storage?.onChanged?.addListener(
    (changes: { [key: string]: chrome.storage.StorageChange }, namespace: string) => {
      if (namespace !== 'local' || !changes['appSettings']) return
      const oldRaw = changes['appSettings'].oldValue as { data?: AppSettings } | undefined
      const newRaw = changes['appSettings'].newValue as { data?: AppSettings } | undefined
      const oldSettings = oldRaw?.data
      const newSettings = newRaw?.data

      if (
        Boolean(oldSettings?.enableScheduledLikes) !== Boolean(newSettings?.enableScheduledLikes)
      ) {
        void loadScheduledLikes()
          .then(mod => mod.syncScheduledLikesAlarm())
          .catch(error => console.error('[ScheduledLikes] Sync failed:', error))
      }

      if (
        Boolean(oldSettings?.enableScheduledBrowse) !== Boolean(newSettings?.enableScheduledBrowse)
      ) {
        void loadScheduledBrowse()
          .then(mod => mod.syncScheduledBrowseAlarm())
          .catch(error => console.error('[ScheduledBrowse] Sync failed:', error))
      }
    }
  )

  // 启动时轻量检查：功能未启用时直接清理可能残留的闹钟，不加载计划任务模块
  void Promise.all([
    readAppSettingsFlag('enableScheduledLikes').then(async enabled => {
      if (enabled) {
        const mod = await loadScheduledLikes()
        await mod.syncScheduledLikesAlarm()
      } else {
        await chromeAPI.alarms.clear(SCHEDULED_LIKES_ALARM_NAME)
      }
    }),
    readAppSettingsFlag('enableScheduledBrowse').then(async enabled => {
      if (enabled) {
        const mod = await loadScheduledBrowse()
        await mod.syncScheduledBrowseAlarm()
      } else {
        await chromeAPI.alarms.clear(SCHEDULED_BROWSE_ALARM_NAME)
      }
    })
  ]).catch(error => {
    console.error('[ScheduledTasks] Startup sync failed:', error)
  })
}
