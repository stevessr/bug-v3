/**
 * 图片 MutationObserver
 * 监听页面变化并检查媒体大图查看器中的新图片与切图操作
 */

import { getAutoDownloadManager } from './manager'
import { PAGER_TRACK_SELECTOR } from './mediaTarget'

let observer: MutationObserver | null = null
const pagerObservers = new Map<HTMLElement, MutationObserver>()

function cleanupDisconnectedPagerObservers(): void {
  for (const [track, trackObserver] of pagerObservers.entries()) {
    if (!track.isConnected) {
      trackObserver.disconnect()
      pagerObservers.delete(track)
    }
  }
}

function observePagerTrack(track: HTMLElement): void {
  if (pagerObservers.has(track) || !track.isConnected) return

  const manager = getAutoDownloadManager()
  const trackObserver = new MutationObserver(() => {
    if (!track.isConnected) {
      trackObserver.disconnect()
      pagerObservers.delete(track)
      return
    }
    manager.checkForImages(track)
  })

  trackObserver.observe(track, {
    attributes: true,
    attributeFilter: ['style']
  })

  pagerObservers.set(track, trackObserver)
}

function scanAndObservePagerTracks(root: Element | Document): void {
  if (root instanceof Element && (root.tagName === 'ARTICLE' || root.closest('article'))) {
    return
  }

  if (root instanceof HTMLElement) {
    if (root.matches(PAGER_TRACK_SELECTOR)) {
      observePagerTrack(root)
    }
    const ancestorTrack = root.closest(PAGER_TRACK_SELECTOR)
    if (ancestorTrack instanceof HTMLElement) {
      observePagerTrack(ancestorTrack)
    }
  }

  root.querySelectorAll(PAGER_TRACK_SELECTOR).forEach(el => {
    if (el instanceof HTMLElement) {
      observePagerTrack(el)
    }
  })
}

export function startImageObserver(): void {
  if (observer || !document.body) return

  const manager = getAutoDownloadManager()

  observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        if (mutation.removedNodes.length > 0 && pagerObservers.size > 0) {
          cleanupDisconnectedPagerObservers()
        }
        mutation.addedNodes.forEach(node => {
          if (node.nodeType === 1) {
            const element = node as Element
            scanAndObservePagerTracks(element)
            manager.checkForImages(element)
          }
        })
      } else if (
        mutation.type === 'attributes' &&
        (mutation.target as HTMLElement).tagName === 'IMG'
      ) {
        manager.checkImage(mutation.target as HTMLImageElement)
      }
    }
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset']
  })

  // 初始扫描
  scanAndObservePagerTracks(document.body)
  manager.checkForImages(document.body)
}

export function stopImageObserver(): void {
  if (observer) {
    observer.disconnect()
    observer = null
  }
  for (const trackObserver of pagerObservers.values()) {
    trackObserver.disconnect()
  }
  pagerObservers.clear()
}
