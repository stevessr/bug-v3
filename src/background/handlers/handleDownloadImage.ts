import { getMediaDedupeKey } from '../../utils/xMediaKey'

const DOWNLOAD_DEDUPE_TTL_MS = 5000
const recentDownloads = new Map<string, number>()
const inFlightDownloads = new Set<string>()
let restoreUiTimer: ReturnType<typeof setTimeout> | null = null

function pruneRecentDownloads(now: number): void {
  for (const [key, timestamp] of recentDownloads.entries()) {
    if (now - timestamp >= DOWNLOAD_DEDUPE_TTL_MS) {
      recentDownloads.delete(key)
    }
  }
}

function scheduleRestoreDownloadUi(downloadsApi: typeof chrome.downloads): void {
  if (restoreUiTimer !== null) {
    clearTimeout(restoreUiTimer)
    restoreUiTimer = null
  }

  if (typeof downloadsApi.setUiOptions === 'function') {
    downloadsApi.setUiOptions({ enabled: false })
    restoreUiTimer = setTimeout(() => {
      restoreUiTimer = null
      downloadsApi.setUiOptions({ enabled: true })
    }, 3000)
  } else if (typeof downloadsApi.setShelfEnabled === 'function') {
    downloadsApi.setShelfEnabled(false)
    restoreUiTimer = setTimeout(() => {
      restoreUiTimer = null
      downloadsApi.setShelfEnabled(true)
    }, 3000)
  }
}

/**
 * 处理自动下载图片的请求
 */
export async function handleDownloadImage(message: any, sendResponse: (_resp: any) => void) {
  const { url, source } = message

  if (!url) {
    sendResponse({ success: false, error: 'Missing URL for download' })
    return
  }

  console.log(
    `[DownloadImage] Processing download request for: ${url}, source: ${source || 'unknown'}`
  )

  let dedupeKey: string | null = null

  try {
    // 使用 Chrome downloads API 下载图片
    const chromeAPI = typeof chrome !== 'undefined' ? chrome : null

    if (!chromeAPI || !chromeAPI.downloads) {
      sendResponse({ success: false, error: 'Chrome downloads API not available' })
      return
    }

    const now = Date.now()
    pruneRecentDownloads(now)

    const key = getMediaDedupeKey(url)
    const lastTs = recentDownloads.get(key)
    if (
      inFlightDownloads.has(key) ||
      (lastTs !== undefined && now - lastTs < DOWNLOAD_DEDUPE_TTL_MS)
    ) {
      console.log(`[DownloadImage] Deduplicated download request: ${url} (${key})`)
      sendResponse({ success: true, deduplicated: true })
      return
    }

    dedupeKey = key
    inFlightDownloads.add(dedupeKey)

    // 从 URL 中提取文件名
    let filename = 'image'
    try {
      const parsedUrl = new URL(url)
      const pathname = parsedUrl.pathname
      const lastSegment = pathname.split('/').pop()
      if (lastSegment) {
        filename = lastSegment
      }

      // 如果有查询参数，尝试获取 format 参数
      const format = parsedUrl.searchParams.get('format')
      if (format && !filename.includes(`.${format}`)) {
        filename += `.${format}`
      }
    } catch (e) {
      // 如果 URL 解析失败，使用默认文件名
      console.warn('[DownloadImage] Failed to parse URL for filename:', e)
    }

    // 尝试禁用下载栏以实现静默下载
    try {
      scheduleRestoreDownloadUi(chromeAPI.downloads)
    } catch (e) {
      // 忽略权限或其他错误
      console.warn('[DownloadImage] Failed to disable download shelf:', e)
    }

    // 开始下载
    const activeKey = dedupeKey
    chromeAPI.downloads.download(
      {
        url: url,
        filename: filename,
        saveAs: false // 不显示保存对话框，直接下载
      },
      (downloadId?: number) => {
        inFlightDownloads.delete(activeKey)
        if (chromeAPI.runtime.lastError) {
          console.error('[DownloadImage] Download failed:', chromeAPI.runtime.lastError)
          sendResponse({ success: false, error: chromeAPI.runtime.lastError.message })
        } else {
          recentDownloads.set(activeKey, Date.now())
          console.log(`[DownloadImage] Download started successfully, ID: ${downloadId}`)
          sendResponse({ success: true, downloadId })
        }
      }
    )
  } catch (error: any) {
    if (dedupeKey) {
      inFlightDownloads.delete(dedupeKey)
    }
    console.error('[DownloadImage] Error processing download:', error)
    sendResponse({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    })
  }
}
