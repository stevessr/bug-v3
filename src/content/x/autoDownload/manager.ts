import { DOA, createE } from '../../utils/dom/createEl'
import type { DownloadImageMessage } from '../../../types/messages'
import { getMediaDedupeKey } from '../../../utils/xMediaKey'

import { getImageCandidateUrls, isAutoDownloadTargetImage } from './mediaTarget'
import { decodeHistory, decodeSettings, encodeHistory, encodeSettings } from './storageCodec'

/**
 * X.com 图片自动下载管理器
 * 根据配置的 URL 后缀自动下载图片
 * 历史与设置使用高压缩率存储格式（见 storageCodec.ts）
 */

const STORAGE_KEY = 'x-autodownload-settings'
const HISTORY_KEY = 'x-autodownload-history'
const HISTORY_EXPIRY_TIME = 24 * 60 * 60 * 1000 // 24 hours

export interface AutoDownloadSettings {
  enableAutoDownload: boolean
  autoDownloadSuffixes: string[]
}

const DEFAULT_SETTINGS: AutoDownloadSettings = {
  enableAutoDownload: false,
  autoDownloadSuffixes: ['name=large', 'name=4096x4096']
}

/**
 * 发送消息到 background script
 */
interface DownloadImageResponse {
  success: boolean
  deduplicated?: boolean
  error?: string
}

function sendMessageToBackground(message: DownloadImageMessage): Promise<DownloadImageResponse> {
  const { promise, resolve } = Promise.withResolvers<DownloadImageResponse>()
  try {
    const runtime = (window as unknown as { chrome?: typeof globalThis.chrome }).chrome?.runtime
    if (runtime?.sendMessage) {
      runtime.sendMessage(message, (response: unknown) => {
        if (
          response &&
          typeof response === 'object' &&
          typeof (response as { success: unknown }).success === 'boolean'
        ) {
          resolve(response as DownloadImageResponse)
        } else {
          resolve({ success: false, error: 'Invalid response from background' })
        }
      })
    } else {
      resolve({ success: false, error: 'chrome.runtime.sendMessage not available' })
    }
  } catch (e) {
    resolve({ success: false, error: e instanceof Error ? e.message : String(e) })
  }
  return promise
}

/**
 * 升级 URL 质量：将 medium 替换为 large
 * 例如：name=medium -> name=large
 */
function upgradeImageQuality(url: string): string {
  try {
    const u = new URL(url)
    const name = u.searchParams.get('name')
    if (name === 'medium') {
      u.searchParams.set('name', 'large')
      return u.toString()
    }
  } catch {
    // 如果 URL 解析失败，尝试简单字符串替换
    if (url.includes('name=medium')) {
      return url.replace('name=medium', 'name=large')
    }
  }
  return url
}

/**
 * 规范化 URL
 */
function normalizeUrl(raw: string): string | null {
  if (!raw) return null
  raw = raw.trim()

  // 从 CSS url() 格式中提取
  const urlMatch = raw.match(/url\((?:\s*['"]?)(.*?)(?:['"]?\s*)\)/)
  if (urlMatch) raw = urlMatch[1]

  // 处理协议
  if (raw.startsWith('//')) raw = 'https:' + raw
  else if (raw.startsWith('/')) raw = window.location.origin + raw

  // 清理 URL
  if (raw.includes(',')) raw = raw.split(',')[0]
  raw = raw.split(' ')[0]
  raw = raw.replace(/:large$|:orig$/i, '')

  if (!/^https?:\/\//i.test(raw)) return null

  // 验证是 Twitter/X 的域名
  try {
    const u = new URL(raw)
    const host = u.hostname.toLowerCase()
    const allowed = ['pbs.twimg.com', 'twimg.com', 'twitter.com', 'x.com']
    const ok = allowed.some(a => host === a || host.endsWith('.' + a))
    if (!ok) return null
  } catch {
    return null
  }

  // 自动升级图片质量：medium -> large
  raw = upgradeImageQuality(raw)

  return raw
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Toast 容器管理
 */
let toastContainer: HTMLElement | null = null

function getToastContainer() {
  if (!toastContainer) {
    toastContainer = createE('div', {
      id: 'x-autodownload-toast-container',
      style: `
      position: fixed;
      right: max(16px, env(safe-area-inset-right));
      bottom: max(20px, env(safe-area-inset-bottom));
      display: flex;
      flex-direction: column-reverse;
      align-items: flex-end;
      gap: 10px;
      z-index: 10000;
      pointer-events: none;
      max-width: calc(100vw - 32px);
    `
    })
    DOA(toastContainer)
  }
  return toastContainer
}

/**
 * 显示 Toast 提示（支持多条堆叠）
 */
function showToast(message: string, type: 'success' | 'error' = 'success') {
  const container = getToastContainer()
  const toast = createE('div', {
    text: message,
    style: `
    background: ${type === 'success' ? 'rgba(29, 155, 240, 0.9)' : 'rgba(244, 33, 46, 0.9)'};
    color: white;
    padding: 10px 20px;
    border-radius: 20px;
    font-size: 14px;
    font-weight: 500;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    opacity: 0;
    transform: translateY(20px);
    transition: all 0.3s ease;
    white-space: nowrap;
    max-width: min(80vw, 360px);
    overflow: hidden;
    text-overflow: ellipsis;
  `
  })

  container.appendChild(toast)

  // 动画进入
  requestAnimationFrame(() => {
    toast.style.opacity = '1'
    toast.style.transform = 'translateY(0)'
  })

  // 3 秒后消失
  setTimeout(() => {
    toast.style.opacity = '0'
    toast.style.transform = 'translateY(20px)'
    setTimeout(() => {
      toast.remove()
      // 如果容器空了，清理容器
      if (container.childNodes.length === 0) {
        container.remove()
        toastContainer = null
      }
    }, 300)
  }, 3000)
}

export class AutoDownloadManager {
  private settings: AutoDownloadSettings = { ...DEFAULT_SETTINGS }
  private history: Map<string, number> = new Map()
  private historyMediaIndex: Map<string, number> = new Map()
  private inFlightDownloads: Set<string> = new Set()
  private initialized = false
  private initPromise: Promise<void> | null = null
  private storageListenerBound = false
  private historySaveInFlight: Promise<void> | null = null
  private historySaveDirty = false

  init(): Promise<void> {
    if (this.initialized) return Promise.resolve()
    if (this.initPromise) return this.initPromise

    const run = async () => {
      try {
        await this.loadSettings()
        await this.loadHistory()
        this.cleanExpiredHistory()
        this.bindStorageListener()
        this.initialized = true
      } catch (error) {
        this.initPromise = null
        throw error
      }
    }

    this.initPromise = run()
    return this.initPromise
  }

  private bindStorageListener(): void {
    if (this.storageListenerBound || typeof window === 'undefined') return
    this.storageListenerBound = true

    window.addEventListener('storage', event => {
      if (event.storageArea !== localStorage) return
      if (event.key === HISTORY_KEY && event.newValue) {
        void this.mergeStoredHistory(event.newValue)
      } else if (event.key === STORAGE_KEY) {
        void this.loadSettings()
      }
    })
  }

  private rebuildHistoryMediaIndex(): void {
    this.historyMediaIndex.clear()
    for (const [url, timestamp] of this.history.entries()) {
      const mediaKey = getMediaDedupeKey(url)
      const prev = this.historyMediaIndex.get(mediaKey)
      if (prev === undefined || timestamp > prev) {
        this.historyMediaIndex.set(mediaKey, timestamp)
      }
    }
  }

  private mergeDecodedHistory(decoded: Map<string, number>): void {
    const now = Date.now()
    for (const [url, timestamp] of decoded.entries()) {
      if (now - timestamp >= HISTORY_EXPIRY_TIME) continue
      const existing = this.history.get(url)
      if (existing === undefined || timestamp > existing) {
        this.history.set(url, timestamp)
      }
    }
    this.rebuildHistoryMediaIndex()
  }

  private async mergeStoredHistory(raw: string): Promise<void> {
    try {
      const decoded = await decodeHistory(raw)
      this.mergeDecodedHistory(decoded)
    } catch (error) {
      console.warn('[AutoDownloadManager] Failed to sync history from storage event:', error)
    }
  }

  private async loadSettings(): Promise<void> {
    try {
      const stored = localStorage.getItem(STORAGE_KEY)
      const parsed = decodeSettings(stored, DEFAULT_SETTINGS)
      this.settings = parsed
    } catch (error) {
      console.warn('[AutoDownloadManager] Failed to load settings:', error)
    }
  }

  private async loadHistory(): Promise<void> {
    try {
      const stored = localStorage.getItem(HISTORY_KEY)
      const decoded = await decodeHistory(stored ?? '')
      this.mergeDecodedHistory(decoded)
    } catch (error) {
      console.warn('[AutoDownloadManager] Failed to load history:', error)
    }
  }

  private async saveSettings(): Promise<void> {
    try {
      localStorage.setItem(STORAGE_KEY, encodeSettings(this.settings))
    } catch (error) {
      console.warn('[AutoDownloadManager] Failed to save settings:', error)
    }
  }

  private saveHistory(): Promise<void> {
    if (this.historySaveInFlight) {
      this.historySaveDirty = true
      return this.historySaveInFlight
    }

    const flush = async () => {
      try {
        do {
          this.historySaveDirty = false
          localStorage.setItem(HISTORY_KEY, await encodeHistory(this.history))
        } while (this.historySaveDirty)
      } catch (error) {
        console.warn('[AutoDownloadManager] Failed to save history:', error)
      } finally {
        this.historySaveInFlight = null
      }
    }

    this.historySaveInFlight = flush()
    return this.historySaveInFlight
  }

  private cleanExpiredHistory(): void {
    const now = Date.now()
    let changed = false

    for (const [url, timestamp] of this.history.entries()) {
      if (now - timestamp >= HISTORY_EXPIRY_TIME) {
        this.history.delete(url)
        changed = true
      }
    }

    this.rebuildHistoryMediaIndex()

    if (changed) {
      this.saveHistory()
    }
  }

  private isInHistory(url: string): boolean {
    const now = Date.now()
    const mediaKey = getMediaDedupeKey(url)
    const exactTimestamp = this.history.get(url)
    const mediaTimestamp = this.historyMediaIndex.get(mediaKey)

    if (
      (exactTimestamp !== undefined && now - exactTimestamp < HISTORY_EXPIRY_TIME) ||
      (mediaTimestamp !== undefined && now - mediaTimestamp < HISTORY_EXPIRY_TIME)
    ) {
      return true
    }

    let changed = false
    if (exactTimestamp !== undefined) {
      this.history.delete(url)
      changed = true
    }
    if (mediaTimestamp !== undefined) {
      for (const [entryUrl, ts] of this.history.entries()) {
        if (getMediaDedupeKey(entryUrl) === mediaKey && now - ts >= HISTORY_EXPIRY_TIME) {
          this.history.delete(entryUrl)
          changed = true
        }
      }
      this.historyMediaIndex.delete(mediaKey)
    }

    if (changed) {
      this.saveHistory()
    }
    return false
  }

  private addToHistory(url: string): void {
    const now = Date.now()
    this.history.set(url, now)
    const mediaKey = getMediaDedupeKey(url)
    const prev = this.historyMediaIndex.get(mediaKey)
    if (prev === undefined || now > prev) {
      this.historyMediaIndex.set(mediaKey, now)
    }
    this.saveHistory()
  }

  getSettings(): AutoDownloadSettings {
    return { ...this.settings }
  }

  async updateSettings(key: 'enableAutoDownload', value: boolean): Promise<void>
  async updateSettings(key: 'autoDownloadSuffixes', value: string[]): Promise<void>
  async updateSettings(key: keyof AutoDownloadSettings, value: boolean | string[]): Promise<void> {
    if (key === 'autoDownloadSuffixes') {
      this.settings.autoDownloadSuffixes = Array.isArray(value)
        ? value
        : this.settings.autoDownloadSuffixes
    } else {
      this.settings.enableAutoDownload = value === true
    }
    await this.saveSettings()
  }

  matchesSuffixes(url: string): boolean {
    const suffixes = this.settings.autoDownloadSuffixes
    if (!Array.isArray(suffixes) || suffixes.length === 0) return false

    const decodedUrl = safeDecodeURIComponent(url)
    return suffixes.some(suffix => suffix && decodedUrl.includes(suffix))
  }

  shouldDownload(url: string): boolean {
    if (!this.settings.enableAutoDownload) return false
    if (this.inFlightDownloads.has(getMediaDedupeKey(url))) return false
    if (this.isInHistory(url)) return false
    return this.matchesSuffixes(url)
  }

  async triggerAutoDownload(imageUrl: string): Promise<void> {
    if (this.initPromise && !this.initialized) {
      await this.initPromise
    }
    if (!this.shouldDownload(imageUrl)) return

    const dedupeKey = getMediaDedupeKey(imageUrl)
    this.inFlightDownloads.add(dedupeKey)
    this.addToHistory(imageUrl)

    console.log(`[AutoDownloadManager] Triggering download for: ${imageUrl}`)

    try {
      // 发送消息给 background 处理下载（source 仅用于后台日志，非类型化字段）
      const response = await sendMessageToBackground({
        type: 'DOWNLOAD_IMAGE',
        url: imageUrl
      })

      if (response?.success) {
        if (response.deduplicated) {
          console.log(`[AutoDownloadManager] Download deduplicated by background: ${imageUrl}`)
          return
        }
        console.log(`[AutoDownloadManager] Download started: ${imageUrl}`)
        // 提取文件名用于显示
        let displayFilename = 'image'
        try {
          const u = new URL(imageUrl)
          const pathname = u.pathname
          const name = pathname.split('/').pop()
          if (name) displayFilename = name
        } catch {
          /* ignore */
        }
        showToast(`Started: ${displayFilename}`, 'success')
      } else {
        console.error(`[AutoDownloadManager] Download failed: ${imageUrl}`, response?.error)
        showToast('Download failed', 'error')
      }
    } finally {
      this.inFlightDownloads.delete(dedupeKey)
    }
  }

  /**
   * 检查单个图片并触发下载
   * 仅处理媒体大图查看器（Lightbox）中的当前图片，跳过 <article> 时间线/回复帖子等缩略图
   */
  checkImage(img: HTMLImageElement): void {
    if (!this.settings.enableAutoDownload) return
    if (!img.getAttribute('src') && !img.getAttribute('srcset') && !img.src) return
    if (!isAutoDownloadTargetImage(img)) return

    const candidates = getImageCandidateUrls(img, normalizeUrl)
    const targetUrl = candidates.find(url => this.matchesSuffixes(url))
    if (targetUrl) {
      void this.triggerAutoDownload(targetUrl)
    }
  }

  /**
   * 检查元素及其子元素中的所有图片
   */
  checkForImages(root: Element | Document): void {
    if (!this.settings.enableAutoDownload) return

    if ((root as HTMLElement).tagName === 'IMG') {
      this.checkImage(root as HTMLImageElement)
      return
    }

    if (root instanceof Element) {
      // 跳过叶子节点与帖子正文 <article> 子树，避免滚动或计数器刷新时做无谓扫描
      if (root.childElementCount === 0) return
      if (root.tagName === 'ARTICLE' || root.closest('article')) return
    }

    const imgs = root.querySelectorAll('img')
    imgs.forEach(img => this.checkImage(img as HTMLImageElement))
  }
}

// 单例
let managerInstance: AutoDownloadManager | null = null

export function getAutoDownloadManager(): AutoDownloadManager {
  if (!managerInstance) {
    managerInstance = new AutoDownloadManager()
  }
  return managerInstance
}
