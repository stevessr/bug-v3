import type { AddEmojiButtonData } from '../types/main'
import { createE, DQS, DQSA } from '../../utils/dom/createEl'

import { setupButtonClickHandler } from './emoji-button'
import { extractNameFromUrl } from './picture'

import { extractDiscourseUploadMetadata } from '@/utils/discourseUploadMetadata'

function createMfpEmojiButton(data: AddEmojiButtonData): HTMLElement {
  const button = createE('button', {
    class: 'pswp__button emoji-add-link',
    type: 'button',
    ti: '添加到未分组表情',
    in: `<svg aria-hidden="true" class="pswp__icn" viewBox="0 0 32 32" width="32" height="32"><use class="pswp__icn-shadow" href="#pswp__icn-emoji-add"></use><path id="pswp__icn-emoji-add" d="M15 6h2v9h9v2h-9v9h-2v-9H6v-2h9z"></path></svg>`
  })
  button.setAttribute('aria-label', '添加表情')
  setupButtonClickHandler(button, data)
  return button
}

function addEmojiButtonToMfp(mfpContainer: Element) {
  // 仅处理 pswp__top-bar 结构
  const topBar =
    mfpContainer.querySelector('.pswp__top-bar') ||
    (mfpContainer.classList.contains('pswp__top-bar') ? mfpContainer : null)
  if (!topBar) return
  if (topBar.querySelector('.emoji-add-link')) return
  const originalBtn = topBar.querySelector(
    '.pswp__button--original-image'
  ) as HTMLAnchorElement | null
  const downloadBtn = topBar.querySelector(
    '.pswp__button--download-image'
  ) as HTMLAnchorElement | null
  let imgUrl = ''
  if (originalBtn && originalBtn.href) {
    imgUrl = originalBtn.href
  } else if (downloadBtn && downloadBtn.href) {
    imgUrl = downloadBtn.href
  }
  if (!imgUrl) return
  // 优先取图片标题
  let name = ''
  const captionTitle = DQS('.pswp__caption-title')
  if (captionTitle && captionTitle.textContent && captionTitle.textContent.trim().length > 0) {
    name = captionTitle.textContent.trim()
  }
  // 兜底：按钮 title 或链接名
  if (!name) {
    if (originalBtn && originalBtn.title) {
      name = originalBtn.title
    } else if (downloadBtn && downloadBtn.title) {
      name = downloadBtn.title
    }
  }
  if (!name || name.length < 2) name = extractNameFromUrl(imgUrl)
  name = name.trim() || '表情'
  const emojiData = {
    name,
    url: imgUrl,
    ...extractDiscourseUploadMetadata(
      imgUrl,
      originalBtn?.getAttribute('href'),
      downloadBtn?.getAttribute('href')
    )
  }
  const addButton = createMfpEmojiButton(emojiData)
  if (downloadBtn && downloadBtn.parentElement) {
    downloadBtn.parentElement.insertBefore(addButton, downloadBtn.nextSibling)
  } else {
    topBar.appendChild(addButton)
  }
}

export function scanForMagnificPopup() {
  // 仅处理 pswp__top-bar 结构
  const topBars = DQSA('.pswp__top-bar')
  topBars.forEach(topBar => {
    addEmojiButtonToMfp(topBar)
  })
}

export function observeMagnificPopup(): MutationObserver {
  // 启动时先立即扫描一次（确保现有弹窗处理到位）
  scanForMagnificPopup()

  // 简单防抖，聚合短时间内的多次 DOM 变更
  function debounce<T extends (...args: any[]) => void>(fn: T, wait = 100) {
    let timer: number | null = null
    return (...args: Parameters<T>) => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        fn(...args)
      }, wait)
    }
  }

  const debouncedScan = debounce(scanForMagnificPopup, 100)

  // 仅当新增节点涉及 PhotoSwipe 弹窗结构时触发防抖扫描，避免普通页面滚动/发帖反复全量扫描
  const PSWP_TRIGGER_SELECTOR = '.pswp, .pswp__top-bar, .mfp-wrap'
  const observer = new MutationObserver(mutations => {
    for (const m of mutations) {
      if (m.type !== 'childList' || m.addedNodes.length === 0) continue
      for (const node of Array.from(m.addedNodes)) {
        if (node.nodeType !== 1) continue
        const el = node as Element
        if (el.classList?.contains('emoji-add-link') || el.classList?.contains('pswp__button')) {
          continue
        }
        if (
          el.matches(PSWP_TRIGGER_SELECTOR) ||
          (el.childElementCount > 0 && el.querySelector(PSWP_TRIGGER_SELECTOR))
        ) {
          debouncedScan()
          return
        }
      }
    }
  })

  observer.observe(document.body, { childList: true, subtree: true, attributes: false })
  return observer
}
