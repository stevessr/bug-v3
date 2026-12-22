<script setup lang="ts">
/**
 * CachedImage 组件
 * 自动使用 IndexedDB 缓存的图片，如果缓存可用则使用 blob URL
 * 当启用 IndexedDB 缓存时，强制使用缓存，失败则显示 404 占位图
 * 加载过程中显示转圈动画
 */
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'

import { useEmojiCoreStore } from '@/stores/emojiCoreStore'
import {
  resolveImageCacheStrategy,
  isImageDomainBlocked,
  shouldUseImageCache
} from '@/utils/imageCachePolicy'

let imageCacheModulePromise: Promise<typeof import('@/utils/imageCache')> | null = null
const loadImageCache = () => {
  if (!imageCacheModulePromise) {
    imageCacheModulePromise = import('@/utils/imageCache').catch(error => {
      imageCacheModulePromise = null
      throw error
    })
  }
  return imageCacheModulePromise
}

// 共享 IntersectionObserver：所有 CachedImage 复用单一观察者，避免大网格首屏触发海量 IDB/网络风暴
const visibilityCallbacks = new WeakMap<Element, () => void>()
let sharedVisibilityObserver: IntersectionObserver | null = null

const getSharedVisibilityObserver = (): IntersectionObserver | null => {
  if (typeof IntersectionObserver === 'undefined') return null
  if (!sharedVisibilityObserver) {
    sharedVisibilityObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const callback = visibilityCallbacks.get(entry.target)
          visibilityCallbacks.delete(entry.target)
          sharedVisibilityObserver?.unobserve(entry.target)
          callback?.()
        }
      },
      { rootMargin: '250px 0px', threshold: 0 }
    )
  }
  return sharedVisibilityObserver
}

const observeOnceVisible = (el: Element, callback: () => void) => {
  const observer = getSharedVisibilityObserver()
  if (!observer) {
    callback()
    return
  }
  visibilityCallbacks.set(el, callback)
  observer.observe(el)
}

const unobserveVisibility = (el: Element | null) => {
  if (!el) return
  if (visibilityCallbacks.has(el)) {
    visibilityCallbacks.delete(el)
    sharedVisibilityObserver?.unobserve(el)
  }
}

// 并发限流队列：防止快速滚动数百张表情时同时发起上百个 IDB/fetch 请求
const MAX_CONCURRENT_CACHE_LOADS = 8
let activeCacheLoads = 0
const cacheLoadQueue: Array<() => void> = []

const runWithCacheConcurrency = <T,>(
  task: () => Promise<T>,
  isStale: () => boolean
): Promise<T | undefined> => {
  if (isStale()) return Promise.resolve(undefined)
  return new Promise<T | undefined>((resolve, reject) => {
    const start = async () => {
      if (isStale()) {
        resolve(undefined)
        drainCacheQueue()
        return
      }
      activeCacheLoads++
      try {
        resolve(await task())
      } catch (err) {
        reject(err)
      } finally {
        activeCacheLoads--
        drainCacheQueue()
      }
    }

    if (activeCacheLoads < MAX_CONCURRENT_CACHE_LOADS) {
      start()
    } else {
      cacheLoadQueue.push(start)
    }
  })
}

const drainCacheQueue = () => {
  while (activeCacheLoads < MAX_CONCURRENT_CACHE_LOADS && cacheLoadQueue.length > 0) {
    const next = cacheLoadQueue.shift()
    next?.()
  }
}

const props = defineProps<{
  src: string
  alt?: string
  class?: string
  title?: string
  loading?: 'lazy' | 'eager'
}>()

const emojiStore = useEmojiCoreStore()
const wrapperRef = ref<HTMLElement | null>(null)
const displaySrc = ref(props.src)
const isCached = ref(false)
const isError = ref(false)
const isLoading = ref(false)

let requestVersion = 0
let isUnmounted = false
let hasRetriedCache = false
let hasEnteredViewport = false

// 404 占位图 - 使用 data URI 避免额外请求
const ERROR_PLACEHOLDER =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"%3E%3Crect width="64" height="64" fill="%23f0f0f0"/%3E%3Ctext x="32" y="36" text-anchor="middle" fill="%23999" font-size="12"%3E404%3C/text%3E%3C/svg%3E'

const isExtensionPage = () =>
  typeof window !== 'undefined' &&
  (window.location.protocol === 'chrome-extension:' ||
    window.location.protocol === 'moz-extension:' ||
    window.location.protocol === 'safari-extension:')

const shouldUseCache = (url: string) => {
  if (!url) return false
  const strategy = resolveImageCacheStrategy(emojiStore.settings)
  if (strategy === 'force-source') return false
  if (shouldUseImageCache(emojiStore.settings)) return true
  // Extension pages can't embed some cross-origin images due to CORP.
  return isExtensionPage() && (url.startsWith('http://') || url.startsWith('https://'))
}

const shouldForceCache = (url: string) => {
  const strategy = resolveImageCacheStrategy(emojiStore.settings)
  if (strategy === 'force-indexeddb') return true
  if (strategy === 'adaptive' && isImageDomainBlocked(url)) return true
  return false
}

// 异步获取缓存的图片 URL
const loadCachedImage = async (
  url: string,
  options: { forceCache?: boolean; fallbackToSource?: boolean } = {}
) => {
  const version = ++requestVersion
  const isStale = () => isUnmounted || version !== requestVersion || url !== props.src

  if (!url) {
    displaySrc.value = url
    return
  }

  // 对于 blob: 和 data: URL，直接使用
  if (url.startsWith('blob:') || url.startsWith('data:')) {
    displaySrc.value = url
    isLoading.value = false
    return
  }

  if (!shouldUseCache(url)) {
    displaySrc.value = url
    isLoading.value = false
    return
  }

  // 开始加载，显示 loading 状态
  isLoading.value = true
  isError.value = false

  try {
    await runWithCacheConcurrency(async () => {
      const { getCachedImage, cacheImage } = await loadImageCache()
      if (isStale()) return

      // 先尝试从缓存获取
      const cachedUrl = await getCachedImage(url)
      if (isStale()) return
      if (cachedUrl) {
        displaySrc.value = cachedUrl
        isCached.value = true
        isError.value = false
        isLoading.value = false
        return
      }

      // 缓存未命中，尝试缓存图片
      const blobUrl = await cacheImage(url)
      if (isStale()) return
      if (blobUrl) {
        displaySrc.value = blobUrl
        isCached.value = true
        isError.value = false
        isLoading.value = false
        return
      }

      // 缓存失败
      isLoading.value = false
      const forceCache = options.forceCache ?? false
      const fallbackToSource = options.fallbackToSource ?? !forceCache

      if (forceCache) {
        // 强制缓存模式：显示 404 占位图
        displaySrc.value = ERROR_PLACEHOLDER
        isError.value = true
        isCached.value = false
      } else if (fallbackToSource) {
        // 非强制模式：回退到原始 URL
        displaySrc.value = url
        isCached.value = false
      } else {
        displaySrc.value = ERROR_PLACEHOLDER
        isError.value = true
        isCached.value = false
      }
    }, isStale)
  } catch {
    if (isStale()) return
    isLoading.value = false
    const forceCache = options.forceCache ?? false
    const fallbackToSource = options.fallbackToSource ?? !forceCache

    if (forceCache) {
      // 强制缓存模式：显示 404 占位图
      displaySrc.value = ERROR_PLACEHOLDER
      isError.value = true
      isCached.value = false
    } else if (fallbackToSource) {
      // 非强制模式：回退到原始 URL
      displaySrc.value = url
      isCached.value = false
    } else {
      displaySrc.value = ERROR_PLACEHOLDER
      isError.value = true
      isCached.value = false
    }
  }
}

const handleImageError = async () => {
  // 如果已卸载、已经是错误状态或占位图，不再处理
  if (isUnmounted || isError.value || displaySrc.value === ERROR_PLACEHOLDER) {
    return
  }

  if (hasRetriedCache) {
    displaySrc.value = ERROR_PLACEHOLDER
    isError.value = true
    isCached.value = false
    isLoading.value = false
    return
  }

  hasRetriedCache = true
  const version = requestVersion
  const currentSrc = props.src

  // 如果是 blob URL 失败，可能是缓存已过期，尝试重新缓存
  if (displaySrc.value.startsWith('blob:') && currentSrc) {
    try {
      const { cacheImage } = await loadImageCache()
      if (isUnmounted || version !== requestVersion || currentSrc !== props.src) return
      const blobUrl = await cacheImage(currentSrc)
      if (isUnmounted || version !== requestVersion || currentSrc !== props.src) return
      if (blobUrl) {
        displaySrc.value = blobUrl
        isCached.value = true
        return
      }
    } catch {
      if (isUnmounted || version !== requestVersion || currentSrc !== props.src) return
      // 重新缓存失败
    }
  }

  const strategy = resolveImageCacheStrategy(emojiStore.settings)

  // Force-source 模式：在扩展页仍允许回退到缓存，否则容易被 CORP 阻断
  if (strategy === 'force-source') {
    if (currentSrc && isExtensionPage()) {
      await loadCachedImage(currentSrc, { forceCache: true, fallbackToSource: false })
      return
    }
    displaySrc.value = ERROR_PLACEHOLDER
    isError.value = true
    return
  }

  // 失败后尝试缓存加载（auto/adaptive/force-indexeddb）
  if (currentSrc) {
    await loadCachedImage(currentSrc, { forceCache: true, fallbackToSource: false })
    return
  }

  displaySrc.value = ERROR_PLACEHOLDER
  isError.value = true
}

const scheduleSourceLoad = (url: string) => {
  unobserveVisibility(wrapperRef.value)

  if (!url) {
    displaySrc.value = ''
    return
  }

  if (url.startsWith('blob:') || url.startsWith('data:')) {
    displaySrc.value = url
    isLoading.value = false
    return
  }

  const forceCache = shouldForceCache(url)
  const preferCache = shouldUseCache(url) && (forceCache || isExtensionPage())
  if (!preferCache) {
    displaySrc.value = url
    return
  }

  const triggerCacheLoad = () => {
    if (isUnmounted || url !== props.src) return
    hasEnteredViewport = true
    void loadCachedImage(url, {
      forceCache,
      fallbackToSource: !forceCache
    })
  }

  if (props.loading === 'eager' || hasEnteredViewport || !wrapperRef.value) {
    triggerCacheLoad()
    return
  }

  // 离屏懒加载：暂不设置原始 src 避免绕过 IndexedDB，等待进入视口附近（250px）后再触发缓存加载
  displaySrc.value = ''
  observeOnceVisible(wrapperRef.value, triggerCacheLoad)
}

// 监听 src 变化
watch(
  () => props.src,
  newSrc => {
    requestVersion++
    hasRetriedCache = false
    isCached.value = false
    isError.value = false
    isLoading.value = false

    scheduleSourceLoad(newSrc)
  },
  { immediate: false }
)

// 初始加载
onMounted(() => {
  if (props.src) {
    scheduleSourceLoad(props.src)
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  requestVersion++
  unobserveVisibility(wrapperRef.value)
})
</script>

<template>
  <div ref="wrapperRef" class="cached-image-wrapper" :class="$props.class">
    <!-- Loading spinner -->
    <div v-if="isLoading" class="cached-image-loading">
      <svg class="cached-image-spinner" viewBox="0 0 24 24">
        <circle
          cx="12"
          cy="12"
          r="10"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-dasharray="31.4 31.4"
        />
      </svg>
    </div>
    <!-- Image -->
    <img
      v-show="!isLoading"
      :src="displaySrc"
      :alt="alt || ''"
      class="cached-image-img"
      :title="title"
      :loading="loading || 'lazy'"
      :data-original-url="src"
      :data-cached="isCached ? 'true' : undefined"
      :data-error="isError ? 'true' : undefined"
      @error="handleImageError"
    />
  </div>
</template>

<style scoped>
.cached-image-wrapper {
  position: relative;
  display: inline-block;
}

.cached-image-img {
  width: 100%;
  height: 100%;
  object-fit: inherit;
  display: block;
}

.cached-image-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-width: 32px;
  min-height: 32px;
  background: #f5f5f5;
  border-radius: 4px;
}

.cached-image-spinner {
  width: 24px;
  height: 24px;
  color: #999;
  animation: cached-image-spin 1s linear infinite;
}

@keyframes cached-image-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

/* Dark mode support */
@media (prefers-color-scheme: dark) {
  .cached-image-loading {
    background: #333;
  }
  .cached-image-spinner {
    color: #666;
  }
}
</style>
