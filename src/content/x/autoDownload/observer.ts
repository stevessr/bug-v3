/**
 * 图片 MutationObserver
 * 监听页面变化并防抖合并检查媒体大图查看器中的新图片，避免 DOM 抖动导致重复触发下载
 */

import { getAutoDownloadManager } from './manager'

const OBSERVER_DEBOUNCE_MS = 120
const OBSERVER_MAX_WAIT_MS = 350

const IGNORED_CONTAINER_SELECTOR =
  'article, #x-autodownload-toggle, #x-autodownload-settings-menu, #x-autodownload-toast-container, .x-emoji-overlay-wrapper'

let observer: MutationObserver | null = null
let debounceTimer: number | null = null
let firstQueuedAt = 0
const pendingRoots = new Set<Element>()
const pendingImgs = new Set<HTMLImageElement>()

function isIgnoredMutationNode(el: Element): boolean {
  if (
    el.tagName === 'ARTICLE' ||
    el.id === 'x-autodownload-toggle' ||
    el.id === 'x-autodownload-settings-menu' ||
    el.id === 'x-autodownload-toast-container' ||
    el.classList?.contains('x-emoji-overlay-wrapper')
  ) {
    return true
  }
  return Boolean(el.closest(IGNORED_CONTAINER_SELECTOR))
}

function flushPending(): void {
  debounceTimer = null
  firstQueuedAt = 0

  const roots = Array.from(pendingRoots)
  const imgs = Array.from(pendingImgs)
  pendingRoots.clear()
  pendingImgs.clear()

  const manager = getAutoDownloadManager()
  if (!manager.getSettings().enableAutoDownload) return

  const uniqueImgs = new Set<HTMLImageElement>()

  for (const root of roots) {
    if (!root.isConnected || isIgnoredMutationNode(root)) continue
    if (root.tagName === 'IMG') {
      uniqueImgs.add(root as HTMLImageElement)
      continue
    }
    const nestedImgs = root.querySelectorAll('img')
    nestedImgs.forEach(img => {
      if (img.isConnected && !isIgnoredMutationNode(img)) {
        uniqueImgs.add(img as HTMLImageElement)
      }
    })
  }

  for (const img of imgs) {
    if (img.isConnected && !isIgnoredMutationNode(img)) {
      uniqueImgs.add(img)
    }
  }

  for (const img of uniqueImgs) {
    manager.checkImage(img)
  }
}

function scheduleFlush(): void {
  const now = Date.now()
  if (firstQueuedAt === 0) {
    firstQueuedAt = now
  }
  const remainingMax = Math.max(0, OBSERVER_MAX_WAIT_MS - (now - firstQueuedAt))
  const delay = Math.min(OBSERVER_DEBOUNCE_MS, remainingMax)

  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
  }
  debounceTimer = window.setTimeout(flushPending, delay)
}

export function startImageObserver(): void {
  if (observer || !document.body) return

  const manager = getAutoDownloadManager()

  observer = new MutationObserver(mutations => {
    if (!manager.getSettings().enableAutoDownload) return

    let hasQueued = false
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach(node => {
          if (node.nodeType !== 1) return
          const el = node as Element
          if (isIgnoredMutationNode(el)) return

          if (el.tagName === 'IMG') {
            pendingImgs.add(el as HTMLImageElement)
            hasQueued = true
          } else if (el.childElementCount > 0 && el.querySelector('img')) {
            pendingRoots.add(el)
            hasQueued = true
          }
        })
      } else if (
        mutation.type === 'attributes' &&
        (mutation.target as HTMLElement).tagName === 'IMG'
      ) {
        const img = mutation.target as HTMLImageElement
        if (!isIgnoredMutationNode(img)) {
          pendingImgs.add(img)
          hasQueued = true
        }
      }
    }

    if (hasQueued) {
      scheduleFlush()
    }
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset']
  })

  // 初始扫描
  if (manager.getSettings().enableAutoDownload) {
    pendingRoots.add(document.body)
    scheduleFlush()
  }
}

export function stopImageObserver(): void {
  if (observer) {
    observer.disconnect()
    observer = null
  }
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  firstQueuedAt = 0
  pendingRoots.clear()
  pendingImgs.clear()
}
