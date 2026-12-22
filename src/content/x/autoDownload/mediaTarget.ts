import { getMediaDedupeKey } from '../../../utils/xMediaKey'

export { getMediaDedupeKey }

/**
 * X.com 自动下载目标图片识别与候选取值工具
 *
 * 仅允许打开后的媒体大图查看器（Lightbox / Pager / Carousel）中的所有展示图片触发自动下载，
 * 排除时间线、推文详情、回复侧栏等 <article> 帖子以及可点击缩略图链接中的图片。
 */

export const PAGER_TRACK_SELECTOR = '[style*="--pager-drag-offset"]'
const MEDIA_FRAME_SELECTOR = '[style*="--media-aspect-ratio"]'
const CLASSIC_MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"]'
const CLASSIC_MEDIA_VIEWER_SELECTOR =
  '[data-testid="swipe-to-dismiss"], [role="group"][aria-roledescription="carousel"]'
const AVATAR_SELECTOR = '.x-avatar, [data-post-avatar], [data-testid*="UserAvatar"]'
const LIGHTBOX_CLOSE_ICON_SELECTOR =
  ':scope > div > button svg[data-icon="icon-close-md"], :scope > button svg[data-icon="icon-close-md"]'

const FILTERED_PATH_SEGMENTS = [
  '/emoji/',
  '/amplify_video_thumb/',
  '/ext_tw_video_thumb/',
  '/tweet_video_thumb/'
]

/**
 * 过滤不应由图片自动下载处理的非照片类媒体 URL（如表情 SVG、视频封面缩略图）
 */
export function isFilteredMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    const pathname = parsed.pathname.toLowerCase()
    const format = (parsed.searchParams.get('format') || '').toLowerCase()
    if (pathname.endsWith('.svg') || format === 'svg') return true
    return FILTERED_PATH_SEGMENTS.some(segment => pathname.includes(segment))
  } catch {
    return false
  }
}

/**
 * 向上查找是否存在新/旧版 Lightbox 壳层（关闭按钮或模态对话框）
 */
function hasLightboxChrome(start: Element, maxDepth = 8): boolean {
  if (start.closest(CLASSIC_MODAL_SELECTOR)) return true

  let current: Element | null = start.parentElement
  for (let depth = 0; current && current !== document.body && depth < maxDepth; depth++) {
    if (current.tagName === 'MAIN' || current.id === 'react-root') break
    if (current.querySelector(LIGHTBOX_CLOSE_ICON_SELECTOR)) {
      return true
    }
    current = current.parentElement
  }

  return false
}

/**
 * 判断 <img> 是否属于应该触发自动下载的 X.com 媒体大图查看器图片。
 * 多图轮播中的非当前页 slide 通常带有 aria-hidden="true" 与 inert=""，
 * 为确保同一条多图帖打开查看大图时所有图片都能自动下载，这里不跳过轮播内的这些 slide。
 */
export function isAutoDownloadTargetImage(img: HTMLImageElement): boolean {
  if (!img || !img.isConnected) return false

  // 严格排除帖子正文 / 时间线 / 侧栏回复 <article>、可点击缩略图 <a>、附件区与头像
  if (img.closest('article')) return false
  if (img.closest('a')) return false
  if (img.closest('[id$="-attachments"]')) return false
  if (img.closest(AVATAR_SELECTOR)) return false

  // 路径 1：新版 X.com Base UI / Tailwind 媒体 Pager / Carousel 查看器（单图与多图全部下载）
  const pagerTrack = img.closest(PAGER_TRACK_SELECTOR)
  if (pagerTrack) {
    const inMediaFrame = Boolean(img.closest(MEDIA_FRAME_SELECTOR))
    const isViewerImg =
      img.classList.contains('object-contain') && img.classList.contains('select-none')
    if (inMediaFrame || isViewerImg || hasLightboxChrome(pagerTrack)) {
      return true
    }
  }

  // 路径 2：新版媒体查看器（包含 --media-aspect-ratio 且位于 Lightbox 关闭栏 / 对话框内）
  const mediaFrame = img.closest(MEDIA_FRAME_SELECTOR)
  if (mediaFrame && hasLightboxChrome(mediaFrame)) {
    return true
  }

  // 路径 3：旧版 / ARIA 轮播 Lightbox（[role="dialog"] 或关闭按钮壳层 + swipe-to-dismiss / carousel）
  const classicViewer = img.closest(CLASSIC_MEDIA_VIEWER_SELECTOR)
  if (classicViewer && (img.closest(CLASSIC_MODAL_SELECTOR) || hasLightboxChrome(classicViewer))) {
    return true
  }

  return false
}

/**
 * 解析 srcset 字符串，按分辨率/像素密度从高到低返回候选 URL 列表
 */
export function parseSrcsetUrls(srcset: string): string[] {
  if (!srcset) return []

  const rawParts = srcset.split(',')
  const mergedParts: string[] = []
  for (const part of rawParts) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (
      mergedParts.length > 0 &&
      !/\s/.test(mergedParts[mergedParts.length - 1]) &&
      !/^(?:https?:\/\/|\/\/|\/)/i.test(trimmed)
    ) {
      mergedParts[mergedParts.length - 1] += `,${part}`
    } else {
      mergedParts.push(trimmed)
    }
  }

  const entries: Array<{ url: string; kindRank: number; priority: number; order: number }> = []
  for (let i = 0; i < mergedParts.length; i++) {
    const tokens = mergedParts[i].split(/\s+/)
    const url = tokens[0]
    if (!url) continue
    const descriptor = tokens[1] || ''
    let kindRank = 0
    let priority = 1
    const widthMatch = descriptor.match(/^(\d+(?:\.\d+)?)w$/i)
    const densityMatch = descriptor.match(/^(\d+(?:\.\d+)?)x$/i)
    if (widthMatch) {
      kindRank = 2
      priority = Number(widthMatch[1])
    } else if (densityMatch) {
      kindRank = 1
      priority = Number(densityMatch[1])
    }
    entries.push({ url, kindRank, priority, order: i })
  }

  entries.sort((a, b) => b.kindRank - a.kindRank || b.priority - a.priority || b.order - a.order)
  return entries.map(entry => entry.url)
}

/**
 * 提取并规范化 <img> 的所有候选下载 URL（优先高分辨率 srcset，回退 currentSrc / src）
 */
export function getImageCandidateUrls(
  img: HTMLImageElement,
  normalize: (raw: string) => string | null
): string[] {
  const rawCandidates: string[] = []
  const srcset = img.getAttribute('srcset') || img.srcset || ''
  if (srcset) {
    rawCandidates.push(...parseSrcsetUrls(srcset))
  }
  if (img.currentSrc) {
    rawCandidates.push(img.currentSrc)
  }
  const attrSrc = img.getAttribute('src')
  if (attrSrc) {
    rawCandidates.push(attrSrc)
  }
  if (img.src && img.src !== attrSrc) {
    rawCandidates.push(img.src)
  }

  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of rawCandidates) {
    const normalized = normalize(raw)
    if (!normalized || isFilteredMediaUrl(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    unique.push(normalized)
  }

  return unique
}
