/**
 * Bilibili DOM 注入和操作相关功能
 */

import { extractImageUrlFromPicture, extractNameFromUrl } from './bilibili-helper'
import {
  addButtonToPhotoSwipeDebounced,
  observePhotoSwipeContainer,
  resetPhotoSwipeState
} from './bilibili-preview'
import getSelectorsForCurrentUrl from './selectors-by-url'
import { createFloatingButton, createControlButton } from './bilibili-buttons'

import { DQS, DQSA } from '@/content/utils/dom/createEl'
/**
 * 获取当前显示的图片 - 改进 URL 解析
 */
function getCurrentDisplayedImage(): Element | null {
  // 扩展选择器列表以覆盖更多场景
  const selectors = [
    // 主要图片查看器内容
    '.bili-album__watch__content img',
    '.bili-album__watch__content picture',
    '.bili-album__watch__content .bili-album__preview__picture__img',
    '.bili-album__watch__content [style*="background-image"]',

    // 当前活动的图片项
    '.bili-album__watch__track__item.active img',
    '.bili-album__watch__track__item.active picture',

    // 图片预览区域
    '.bili-album__preview__picture img',
    '.bili-album__preview__picture picture',

    // 大图显示区域
    '.bili-album__watch__main img',
    '.bili-album__watch__main picture',

    // 备用选择器
    '.bili-album img[src*="i0.hdslb.com"]',
    '.bili-album img[src*="i1.hdslb.com"]',
    '.bili-album img[src*="i2.hdslb.com"]',
    'img[src*="hdslb.com"]'
  ]

  // 首先尝试找到最相关的图片
  for (const selector of selectors) {
    const elements = DQSA(selector)
    for (const element of elements) {
      const url = extractImageUrlFromPicture(element)
      if (url) {
        // 验证 URL 是否为有效的图片 URL
        if (isValidImageUrl(url)) {
          return element
        }
      }
    }
  }

  return null
}

/**
 * 验证是否为有效的图片 URL
 */
function isValidImageUrl(url: string): boolean {
  try {
    const urlObj = new URL(url)
    // 检查是否为 B 站的图片域名
    const validDomains = ['i0.hdslb.com', 'i1.hdslb.com', 'i2.hdslb.com', 'hdslb.com']
    const isValidDomain = validDomains.some(domain => urlObj.hostname.includes(domain))

    // 检查是否为图片文件扩展名
    const validExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif']
    const hasValidExtension = validExtensions.some(ext =>
      urlObj.pathname.toLowerCase().includes(ext)
    )

    return isValidDomain && (hasValidExtension || urlObj.pathname.includes('/'))
  } catch {
    return false
  }
}

/**
 * 向控制区域添加按钮
 */
function addButtonToControlSection(controlSection: Element) {
  try {
    // Check if button already exists
    if (controlSection.querySelector('.add-emoji')) return

    // Find the currently displayed image
    const currentImage = getCurrentDisplayedImage()
    if (!currentImage) return

    const url = extractImageUrlFromPicture(currentImage)
    if (!url) return

    const name = extractNameFromUrl(url)
    const btn = createControlButton({ name, url })

    // Add the button to the control section
    controlSection.appendChild(btn)
  } catch (e) {
    void e
  }
}

/**
 * 向图片添加浮动按钮
 */
function addButtonToPicture(pictureEl: Element) {
  try {
    // avoid double-inserting
    if (
      (pictureEl as Element).querySelector &&
      (pictureEl as Element).querySelector('.bili-emoji-add-btn')
    )
      return

    // Handle PhotoSwipe (pswp) displayed images specially
    let imgEl: HTMLImageElement | null = null
    if (pictureEl instanceof HTMLImageElement) {
      imgEl = pictureEl
    } else if ((pictureEl as Element).querySelector) {
      imgEl = (pictureEl as Element).querySelector('img') as HTMLImageElement | null
    }

    if (imgEl && imgEl.classList && imgEl.classList.contains('pswp__img')) {
      // Use dedicated PhotoSwipe handler
      addButtonToPhotoSwipeDebounced()
      return
    }

    // Default behavior for other picture containers
    const url = extractImageUrlFromPicture(pictureEl)
    if (!url) return
    const name = extractNameFromUrl(url)

    const parent = pictureEl as HTMLElement
    const btn = createFloatingButton({ name, url })
    parent.appendChild(btn)
  } catch (e) {
    void e
  }
}

/**
 * 扫描页面并注入按钮
 */
export function scanAndInject() {
  // Check for PhotoSwipe previews first (with debouncing)
  // 支持两种容器格式：.pswp__scroll-wrap 和 #pswp__items (opus 页面)
  const pswpContainer = DQS('.pswp__scroll-wrap') || DQS('#pswp__items')
  if (pswpContainer) {
    addButtonToPhotoSwipeDebounced()
  }
  // picture containers
  const selectors = getSelectorsForCurrentUrl()
  const set = new Set<Element>()
  selectors.forEach(sel => {
    DQSA(sel).forEach(el => set.add(el))
  })

  // Batch style reads before writes to avoid layout thrashing
  const needsRelative: HTMLElement[] = []
  set.forEach(el => {
    const parent = el as HTMLElement
    const computed = window.getComputedStyle(parent)
    if (computed.position === 'static' || !computed.position) {
      needsRelative.push(parent)
    }
  })
  for (const parent of needsRelative) {
    parent.style.position = 'relative'
  }

  set.forEach(el => addButtonToPicture(el))

  // Add button to control sections (image viewer controls)
  const controlSections = DQSA('.bili-album__watch__control')
  controlSections.forEach(controlSection => {
    addButtonToControlSection(controlSection)
  })
}

/**
 * Return selector list based on current URL (prioritize opus selectors on opus/t pages)
 */
// getSelectorsForCurrentUrl is provided by ./selectors-by-url

// 防抖定时器和状态管理
let scanDebounceTimer: number | null = null
let pswpObserverInstance: MutationObserver | null = null

/**
 * 观察 DOM 变化并重新注入按钮
 */
export function observeMutations() {
  // 重置 PhotoSwipe 状态
  resetPhotoSwipeState()

  // 按需挂载 PhotoSwipe 专用观察器，避免无容器时的永久轮询
  const ensurePhotoSwipeObserver = () => {
    if (pswpObserverInstance) return
    pswpObserverInstance = observePhotoSwipeContainer(addButtonToPhotoSwipeDebounced)
  }

  // General mutation observer with strict childList filtering (no body-wide class/attribute churn)
  const observer = new MutationObserver(mutations => {
    let needsScan = false
    let needsPswpCheck = false

    for (const m of mutations) {
      if (m.type !== 'childList') continue

      // 避免处理我们自己添加的按钮导致的变化
      let hasButtonChanges = false
      for (const node of m.addedNodes) {
        if (node.nodeType === 1) {
          const element = node as Element
          if (
            element.classList &&
            (element.classList.contains('bili-emoji-add-btn') ||
              element.classList.contains('add-emoji') ||
              element.classList.contains('bili-emoji-batch-parse'))
          ) {
            hasButtonChanges = true
            break
          }
        }
      }
      if (hasButtonChanges) continue

      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue
        const el = node as Element
        if (
          el.classList?.contains('pswp__scroll-wrap') ||
          el.id === 'pswp__items' ||
          (el.querySelector && el.querySelector('.pswp__img, .pswp__scroll-wrap, #pswp__items'))
        ) {
          needsPswpCheck = true
          needsScan = true
          break
        }
        if (el.tagName === 'IMG' || (el.querySelector && el.querySelector('img'))) {
          needsScan = true
        }
      }
    }

    // Debounced scan for general image additions/changes
    if (needsScan) {
      if (scanDebounceTimer) {
        clearTimeout(scanDebounceTimer)
      }
      scanDebounceTimer = window.setTimeout(() => {
        scanAndInject()
        scanDebounceTimer = null
      }, 300)
    }

    // Immediate PhotoSwipe handling + attach targeted observer once container exists
    if (needsPswpCheck) {
      ensurePhotoSwipeObserver()
      addButtonToPhotoSwipeDebounced()
    }
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true
  })

  // 如果当前页面已存在 PhotoSwipe 容器，直接挂载专用观察器
  ensurePhotoSwipeObserver()
}
